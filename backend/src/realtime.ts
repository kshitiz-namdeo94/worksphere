import type { Server as HttpServer } from 'node:http';
import jwt from 'jsonwebtoken';
import { Server as SocketServer, type Socket } from 'socket.io';
import { config } from './config';
import type { Store } from './db/types';

/**
 * Real-time updates (Assessment 07, Step 4).
 *
 * The API runs a single Socket.IO server on the same HTTP server as the
 * REST API. Clients authenticate with the same 15-minute JWT access token
 * the REST API uses, then join rooms for the organisations / projects they
 * are members of. Rooms are named `org:<orgId>` and `project:<projectId>`.
 *
 * Single-process only: Socket.IO runs with its default in-memory adapter,
 * so events only reach sockets connected to this process. A multi-process
 * deployment needs the Redis adapter (@socket.io/redis-adapter) before
 * events can fan out across processes — that is a later step, not this one.
 * No Redis is required to run or test this module.
 */

export interface RealtimePayload {
  organizationId: string;
  projectId: string;
  taskId?: string;
  actorId: string;
  version?: number;
  /** ISO timestamp of the change. */
  at: string;
}

export interface RealtimeEmitter {
  emitToProject(projectId: string, event: string, payload: RealtimePayload): void;
  emitToOrg(orgId: string, event: string, payload: RealtimePayload): void;
}

/** Default emitter: records nothing, used in unit tests and when no socket server is attached. */
export class NoopRealtime implements RealtimeEmitter {
  emitToProject(): void { /* no-op */ }
  emitToOrg(): void { /* no-op */ }
}

/** Emitter backed by a live Socket.IO server. */
export class SocketRealtime implements RealtimeEmitter {
  constructor(private readonly io: SocketServer) { }

  emitToProject(projectId: string, event: string, payload: RealtimePayload): void {
    this.io.to(`project:${projectId}`).emit(event, payload);
  }

  emitToOrg(orgId: string, event: string, payload: RealtimePayload): void {
    this.io.to(`org:${orgId}`).emit(event, payload);
  }
}

let current: RealtimeEmitter = new NoopRealtime();

export function getRealtime(): RealtimeEmitter { return current; }
export function setRealtime(emitter: RealtimeEmitter): void { current = emitter; }

interface SocketUser { id: string; email: string; }
type AuthedSocket = Socket & { data: { user?: SocketUser } };

function joinError(socket: Socket, code: string, message: string, ack?: (res: unknown) => void): void {
  const body = { success: false, error: { code, message } };
  socket.emit('join-error', body);
  if (typeof ack === 'function') ack(body);
}

/**
 * Attach Socket.IO to an existing HTTP server and wire up auth + rooms.
 * Returns the Socket.IO server so the caller can close it on shutdown.
 * Also installs the SocketRealtime emitter as the module-level emitter, so
 * REST routes emit to connected clients via getRealtime().
 */
export function attachRealtime(httpServer: HttpServer, store: Store): SocketServer {
  const io = new SocketServer(httpServer, {
    // Same CORS posture as the REST API (helmet/cors defaults: allow all
    // origins in this codebase). Tighten in production if the web origin
    // is fixed.
    cors: { origin: '*', methods: ['GET', 'POST'] },
  });

  // Handshake auth — the same JWT access token as the REST API, verified
  // with the same secret (see middleware/auth.ts). No token (or a bad one)
  // means the handshake fails with a connect_error on the client.
  io.use((socket, next) => {
    const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
    if (typeof token !== 'string' || !token) { next(new Error('Authentication required')); return; }
    try {
      const payload = jwt.verify(token, config.jwtAccessSecret) as { sub: string; email: string };
      (socket as AuthedSocket).data.user = { id: payload.sub, email: payload.email };
      next();
    } catch {
      next(new Error('Invalid or expired access token'));
    }
  });

  io.on('connection', (socket) => {
    const user = (socket as AuthedSocket).data.user!;

    // Join a project room — only after a membership check against the
    // project's organisation. Non-members get a join-error, never a room.
    socket.on('join-project', async (data: { projectId?: unknown }, ack?: (res: unknown) => void) => {
      try {
        const projectId = typeof data?.projectId === 'string' ? data.projectId : '';
        if (!projectId) { joinError(socket, 'INVALID_REQUEST', 'projectId is required', ack); return; }
        const project = await store.findProjectById(projectId);
        if (!project) { joinError(socket, 'NOT_FOUND', 'Project not found', ack); return; }
        const member = await store.getMembership(project.organizationId, user.id);
        if (!member) { joinError(socket, 'FORBIDDEN', 'You are not a member of this project', ack); return; }
        await socket.join(`project:${projectId}`);
        if (typeof ack === 'function') ack({ success: true, data: { room: `project:${projectId}` } });
      } catch {
        joinError(socket, 'INTERNAL', 'Could not join project room', ack);
      }
    });

    // Join an org room — same membership check, against the org itself.
    socket.on('join-org', async (data: { orgId?: unknown }, ack?: (res: unknown) => void) => {
      try {
        const orgId = typeof data?.orgId === 'string' ? data.orgId : '';
        if (!orgId) { joinError(socket, 'INVALID_REQUEST', 'orgId is required', ack); return; }
        const org = await store.findOrgById(orgId);
        if (!org) { joinError(socket, 'NOT_FOUND', 'Organization not found', ack); return; }
        const member = await store.getMembership(orgId, user.id);
        if (!member) { joinError(socket, 'FORBIDDEN', 'You are not a member of this organization', ack); return; }
        await socket.join(`org:${orgId}`);
        if (typeof ack === 'function') ack({ success: true, data: { room: `org:${orgId}` } });
      } catch {
        joinError(socket, 'INTERNAL', 'Could not join organization room', ack);
      }
    });

    // Rooms are left automatically on disconnect — nothing to do here.
  });

  setRealtime(new SocketRealtime(io));
  return io;
}
