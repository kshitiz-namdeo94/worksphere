import { createServer, type Server as HttpServer } from 'node:http';
import request from 'supertest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';
import { attachRealtime } from '../src/realtime';
import type { Server as SocketServer } from 'socket.io';

/**
 * Real-time updates (Assessment 07). All tests run against a real HTTP
 * server + real Socket.IO server, with the in-memory store. No Redis.
 */
describe('realtime', () => {
  let store: MemoryStore;
  let httpServer: HttpServer;
  let io: SocketServer;
  let baseUrl: string;
  let api: ReturnType<typeof request>;
  const sockets: ClientSocket[] = [];

  beforeAll(async () => {
    store = new MemoryStore();
    const app = createApp(store);
    httpServer = createServer(app);
    io = attachRealtime(httpServer, store);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('could not bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    api = request(baseUrl);
  });

  afterAll(async () => {
    for (const s of sockets) s.disconnect();
    io.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await store.close();
  });

  async function register(email: string) {
    const reg = await api.post('/api/v1/auth/register').send({ email, password: 'password123', fullName: 'Test User' });
    expect(reg.status).toBe(201);
    return { token: reg.body.data.accessToken as string, userId: reg.body.data.user.id as string };
  }
  async function makeOrg(token: string, slug: string) {
    const res = await api.post('/api/v1/organizations').set('Authorization', `Bearer ${token}`).send({ name: `Org ${slug}`, slug });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }
  async function makeProject(token: string, orgId: string) {
    const res = await api.post(`/api/v1/organizations/${orgId}/projects`).set('Authorization', `Bearer ${token}`).send({ name: 'Project A' });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }
  async function makeTask(token: string, projectId: string, title = 'Task 1') {
    const res = await api.post(`/api/v1/projects/${projectId}/tasks`).set('Authorization', `Bearer ${token}`).send({ title });
    expect(res.status).toBe(201);
    return res.body.data as { id: string; version: number };
  }

  function connect(token?: string): ClientSocket {
    const s = ioClient(baseUrl, { auth: token ? { token } : {}, reconnection: false, forceNew: true });
    sockets.push(s);
    return s;
  }
  function once<T>(socket: ClientSocket, event: string, timeoutMs = 5000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
      socket.once(event, (payload: T) => { clearTimeout(timer); resolve(payload); });
    });
  }
  function joinProject(socket: ClientSocket, projectId: string): Promise<unknown> {
    return new Promise((resolve) => socket.emit('join-project', { projectId }, resolve));
  }

  it('member in a project room receives task:updated on REST PATCH', async () => {
    const alice = await register('rt-alice@example.test');
    const orgId = await makeOrg(alice.token, 'rt-org-a');
    const projectId = await makeProject(alice.token, orgId);
    const task = await makeTask(alice.token, projectId);

    const socket = connect(alice.token);
    await once(socket, 'connect');
    const joined = await joinProject(socket, projectId);
    expect((joined as { success: boolean }).success).toBe(true);

    const updatedPromise = once<Record<string, unknown>>(socket, 'task:updated');
    const patch = await api.patch(`/api/v1/tasks/${task.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ version: task.version, status: 'in_progress' });
    expect(patch.status).toBe(200);
    const payload = await updatedPromise;
    expect(payload.organizationId).toBe(orgId);
    expect(payload.projectId).toBe(projectId);
    expect(payload.taskId).toBe(task.id);
    expect(payload.actorId).toBe(alice.userId);
    expect(payload.version).toBe(task.version + 1);
    expect(typeof payload.at).toBe('string');
  });

  it('a socket without a token is rejected', async () => {
    const socket = connect();
    const err = await once<Error>(socket, 'connect_error', 5000);
    expect(err.message).toMatch(/Authentication required/i);
  });

  it('a non-member cannot join a project room and receives nothing', async () => {
    const alice = await register('rt-alice2@example.test');
    const bob = await register('rt-bob@example.test');
    const orgId = await makeOrg(alice.token, 'rt-org-b');
    const projectId = await makeProject(alice.token, orgId);
    const task = await makeTask(alice.token, projectId);

    // Bob is not a member of Alice's org: the join is rejected with an error event.
    const bobSocket = connect(bob.token);
    await once(bobSocket, 'connect');
    const joinErr = once<Record<string, unknown>>(bobSocket, 'join-error');
    bobSocket.emit('join-project', { projectId });
    const errBody = await joinErr;
    expect(errBody.success).toBe(false);
    expect((errBody.error as { code: string }).code).toBe('FORBIDDEN');

    // A task change in that project must not reach Bob.
    let received = false;
    bobSocket.on('task:updated', () => { received = true; });
    const patch = await api.patch(`/api/v1/tasks/${task.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ version: task.version, status: 'done' });
    expect(patch.status).toBe(200);
    await new Promise((r) => setTimeout(r, 500));
    expect(received).toBe(false);
  });

  it('a member joining the project room receives task:created on task creation', async () => {
    const alice = await register('rt-alice3@example.test');
    const orgId = await makeOrg(alice.token, 'rt-org-c');
    const projectId = await makeProject(alice.token, orgId);

    const socket = connect(alice.token);
    await once(socket, 'connect');
    const joined = await joinProject(socket, projectId);
    expect((joined as { success: boolean }).success).toBe(true);

    const createdPromise = once<Record<string, unknown>>(socket, 'task:created');
    const task = await makeTask(alice.token, projectId, 'Hello realtime');
    const payload = await createdPromise;
    expect(payload.organizationId).toBe(orgId);
    expect(payload.projectId).toBe(projectId);
    expect(payload.taskId).toBe(task.id);
    expect(payload.actorId).toBe(alice.userId);
    expect(payload.version).toBe(1);
  });
});
