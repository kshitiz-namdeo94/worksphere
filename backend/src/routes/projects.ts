import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { ApiError, badRequest, forbidden, notFound, ok } from '../errors';
import { auth, type AuthedRequest } from '../middleware/auth';
import { MANAGE_ROLES, WRITE_ROLES, getMemberRole } from '../middleware/tenant';
import { param, parsePagination, validateBody } from '../middleware/validate';
import { ALLOWED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, attachmentSchema, commentSchema, taskSchema, taskUpdateSchema } from '../validation/schemas';
import { paginate, type Role, type Store, type Task, type TaskFilter } from '../db/types';
import { createStorageProvider, type StorageProvider } from '../integrations/storage';
import type { NotificationEvent, NotificationJobData } from '../jobs/handlers';
import type { JobQueue } from '../jobs/queues';
import { buildWebhookEvent } from '../integrations/webhooks';
import { enqueueWebhookDeliveries, taskEventData } from './webhooks';
import { getRealtime, type RealtimePayload } from '../realtime';

/** Best-effort realtime emit — a failed emit must never break the HTTP response. */
function emitToProject(projectId: string, event: string, payload: RealtimePayload): void {
  try { getRealtime().emitToProject(projectId, event, payload); } catch { /* best-effort */ }
}

async function loadTaskOr403(store: Store, req: AuthedRequest) {
  const task = await store.findTaskById(param(req, 'taskId'));
  if (!task) throw notFound();
  const member = await store.getMembership(task.organizationId, req.user!.id);
  if (!member) throw forbidden();
  return task;
}
async function loadProjectOr403(store: Store, req: AuthedRequest) {
  const project = await store.findProjectById(param(req, 'projectId'));
  if (!project) throw notFound();
  const member = await store.getMembership(project.organizationId, req.user!.id);
  if (!member) throw forbidden();
  return project;
}
async function requireRole(store: Store, req: AuthedRequest, organizationId: string, allowed: Role[]): Promise<void> {
  const role = await getMemberRole(store, organizationId, req.user!.id);
  if (!allowed.includes(role)) throw forbidden('Your role does not allow this action');
}

/**
 * Job enqueueing (Assessment 07). Deterministic keys, so the same event
 * enqueued twice creates one job and one notification (capstone rule):
 *  - notifications: `notif:task:<taskId>:v<version>:<event>:<recipientId>`
 *    (the recipient is part of the key: an assignee change notifies both
 *    the new and the previous assignee, and those are two different jobs)
 *  - reminders: `reminder:task:<taskId>`
 * A queue failure must never fail the request that triggered the event,
 * so enqueue errors are logged, not thrown.
 */
function notificationKey(taskId: string, version: number, event: NotificationEvent, recipientId: string): string {
  return `notif:task:${taskId}:v${version}:${event}:${recipientId}`;
}
async function enqueueNotification(jobQueue: JobQueue | undefined, data: NotificationJobData): Promise<void> {
  if (!jobQueue) return;
  try {
    await jobQueue.enqueue('notifications', 'notification', { ...data }, { jobId: data.idempotencyKey, attempts: 3 });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', message: 'Failed to enqueue notification job', jobId: data.idempotencyKey, error: String(e) }));
  }
}
async function enqueueReminder(jobQueue: JobQueue | undefined, data: NotificationJobData, delayMs: number): Promise<void> {
  if (!jobQueue) return;
  try {
    await jobQueue.enqueue('reminders', 'reminder', { ...data }, { jobId: data.idempotencyKey, delayMs, attempts: 3 });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', message: 'Failed to enqueue reminder job', jobId: data.idempotencyKey, error: String(e) }));
  }
}
/** Task due dates are calendar dates; "due within 24h" means due before the end of that day. */
function reminderDelayMs(dueDate: string | null | undefined): number | null {
  if (!dueDate) return null;
  const delayMs = new Date(`${dueDate}T23:59:59.000Z`).getTime() - Date.now();
  return delayMs > 0 && delayMs <= 24 * 60 * 60 * 1000 ? delayMs : null;
}
function notificationData(task: Task, actorId: string, event: NotificationEvent, recipientId: string, title: string, body: string): NotificationJobData {
  return {
    organizationId: task.organizationId, projectId: task.projectId, taskId: task.id,
    actorId, event, recipientUserId: recipientId, title, body,
    idempotencyKey: notificationKey(task.id, task.version, event, recipientId),
    entityType: 'task', entityId: task.id,
  };
}

/** Parse ?status=&search=&assigneeId=&priority=&dueDate=&dueBefore=&dueAfter=&sortBy=&sortOrder= — invalid enums are 400. */
function parseTaskFilter(req: AuthedRequest): TaskFilter {
  const q = req.query;
  const status = q.status ? String(q.status) : undefined;
  const priority = q.priority ? String(q.priority) : undefined;
  const sortBy = q.sortBy ? String(q.sortBy) : undefined;
  const sortOrder = q.sortOrder ? String(q.sortOrder) : undefined;
  if (status && !['todo', 'in_progress', 'in_review', 'done', 'blocked'].includes(status)) throw badRequest(`Invalid status: ${status}`);
  if (priority && !['low', 'medium', 'high', 'urgent'].includes(priority)) throw badRequest(`Invalid priority: ${priority}`);
  if (sortBy && !['due_date', 'created_at'].includes(sortBy)) throw badRequest(`Invalid sortBy: ${sortBy}`);
  if (sortOrder && !['asc', 'desc'].includes(sortOrder)) throw badRequest(`Invalid sortOrder: ${sortOrder}`);
  return {
    status, search: q.search ? String(q.search) : undefined,
    assigneeId: q.assigneeId ? String(q.assigneeId) : undefined,
    priority, dueDate: q.dueDate ? String(q.dueDate) : undefined,
    dueBefore: q.dueBefore ? String(q.dueBefore) : undefined,
    dueAfter: q.dueAfter ? String(q.dueAfter) : undefined,
    parentTaskId: q.parentTaskId ? String(q.parentTaskId) : undefined,
    sortBy: (sortBy as TaskFilter['sortBy']) ?? 'created_at',
    sortOrder: (sortOrder as TaskFilter['sortOrder']) ?? 'asc',
  };
}

/** Projects (flat) + tasks + comments + attachments. Tenant check on EVERY route via the resource's organisation. */
export interface ProjectRoutesOptions {
  /** Override the storage provider (tests pass a fake/Local provider). Defaults to createStorageProvider(): real S3 when configured, local disk otherwise. */
  storageProvider?: StorageProvider;
}

/** Multer for attachment byte uploads: in-memory, 10MB limit (Step 2 rule). Type/size are validated in the handler. */
const attachmentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ATTACHMENT_BYTES } });

export function projectRoutes(store: Store, jobQueue?: JobQueue, options: ProjectRoutesOptions = {}): Router {
  const storage = options.storageProvider ?? createStorageProvider();
  const r = Router();
  r.use(auth);

  r.get('/projects/:projectId', async (req: AuthedRequest, res, next) => {
    try { ok(res, await loadProjectOr403(store, req)); } catch (e) { next(e); }
  });

  // Tasks under a project
  r.post('/projects/:projectId/tasks', validateBody(taskSchema), async (req: AuthedRequest, res, next) => {
    try {
      const project = await loadProjectOr403(store, req);
      await requireRole(store, req, project.organizationId, WRITE_ROLES);
      const task = await store.createTask({
        organizationId: project.organizationId, projectId: project.id, parentTaskId: req.body.parentTaskId ?? null,
        title: req.body.title, description: req.body.description, status: req.body.status ?? 'todo',
        priority: req.body.priority ?? 'medium', assigneeId: req.body.assigneeId ?? null, dueDate: req.body.dueDate ?? null,
      });
      await store.createActivity({ organizationId: project.organizationId, actorId: req.user!.id, entityType: 'task', entityId: task.id, action: 'created', changes: { title: task.title } });
      emitToProject(project.id, 'task:created', { organizationId: project.organizationId, projectId: project.id, taskId: task.id, actorId: req.user!.id, version: task.version, at: new Date().toISOString() });
      // Outbound webhooks (Assessment 08, Part B): one delivery job per subscribed webhook.
      await enqueueWebhookDeliveries(jobQueue, store, buildWebhookEvent({ id: randomUUID(), type: 'task.created', organizationId: project.organizationId, projectId: project.id, taskId: task.id, actorId: req.user!.id, data: taskEventData(task) }));
      if (task.assigneeId) {
        await enqueueNotification(jobQueue, notificationData(task, req.user!.id, 'task_created', task.assigneeId, `New task assigned: ${task.title}`, `You were assigned "${task.title}".`));
      }
      const delayMs = reminderDelayMs(task.dueDate);
      if (delayMs !== null && task.assigneeId) {
        const reminder: NotificationJobData = {
          ...notificationData(task, req.user!.id, 'task_due_soon', task.assigneeId, `Task due soon: ${task.title}`, `"${task.title}" is due on ${task.dueDate}.`),
          idempotencyKey: `reminder:task:${task.id}`,
        };
        await enqueueReminder(jobQueue, reminder, delayMs);
      }
      ok(res, task, 201);
    } catch (e) { next(e); }
  });
  r.get('/projects/:projectId/tasks', async (req: AuthedRequest, res, next) => {
    try {
      const project = await loadProjectOr403(store, req);
      const { page, limit } = parsePagination(req);
      const all = await store.listTasks(project.id, parseTaskFilter(req));
      const { data, pagination } = paginate(all, page, limit);
      ok(res, data, 200, pagination);
    } catch (e) { next(e); }
  });

  // Single task — includes its subtasks. Version comes from body.version or If-Match header.
  r.get('/tasks/:taskId', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      ok(res, { ...task, subtasks: await store.listSubtasks(task.id) });
    } catch (e) { next(e); }
  });
  r.patch('/tasks/:taskId', validateBody(taskUpdateSchema), async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, WRITE_ROLES);
      const expected = req.body.version ?? Number(req.headers['if-match']);
      const { version: _v, ...patch } = req.body;
      const prevAssigneeId = task.assigneeId;
      const updated = await store.updateTaskOptimistic(task.id, expected, patch);
      await store.createActivity({ organizationId: task.organizationId, actorId: req.user!.id, entityType: 'task', entityId: task.id, action: 'updated', changes: { before: { version: task.version }, after: { version: updated.version } } });
      emitToProject(task.projectId, 'task:updated', { organizationId: task.organizationId, projectId: task.projectId, taskId: updated.id, actorId: req.user!.id, version: updated.version, at: new Date().toISOString() });
      await enqueueWebhookDeliveries(jobQueue, store, buildWebhookEvent({ id: randomUUID(), type: 'task.updated', organizationId: task.organizationId, projectId: task.projectId, taskId: updated.id, actorId: req.user!.id, data: taskEventData(updated) }));
      const recipients = new Set<string>();
      const assigneeChanged = patch.assigneeId !== undefined && patch.assigneeId !== prevAssigneeId;
      const statusOrTitleChanged =
        (patch.status !== undefined && patch.status !== task.status) ||
        (patch.title !== undefined && patch.title !== task.title);
      if (assigneeChanged) {
        if (updated.assigneeId) recipients.add(updated.assigneeId);
        if (prevAssigneeId) recipients.add(prevAssigneeId);
      }
      if (statusOrTitleChanged && updated.assigneeId) recipients.add(updated.assigneeId);
      for (const recipientId of recipients) {
        await enqueueNotification(jobQueue, notificationData(updated, req.user!.id, 'task_updated', recipientId, `Task updated: ${updated.title}`, `"${updated.title}" was updated.`));
      }
      ok(res, updated);
    } catch (e) { next(e); }
  });
  r.delete('/tasks/:taskId', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, MANAGE_ROLES);
      await store.deleteTask(task.id);
      await store.createActivity({ organizationId: task.organizationId, actorId: req.user!.id, entityType: 'task', entityId: task.id, action: 'deleted', changes: { title: task.title } });
      emitToProject(task.projectId, 'task:deleted', { organizationId: task.organizationId, projectId: task.projectId, taskId: task.id, actorId: req.user!.id, at: new Date().toISOString() });
      await enqueueWebhookDeliveries(jobQueue, store, buildWebhookEvent({ id: randomUUID(), type: 'task.deleted', organizationId: task.organizationId, projectId: task.projectId, taskId: task.id, actorId: req.user!.id, data: taskEventData(task) }));
      ok(res, { deleted: true, id: task.id });
    } catch (e) { next(e); }
  });

  // Comments
  r.post('/tasks/:taskId/comments', validateBody(commentSchema), async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, WRITE_ROLES);
      const c = await store.createComment(task.id, task.organizationId, req.user!.id, req.body.body);
      emitToProject(task.projectId, 'comment:added', { organizationId: task.organizationId, projectId: task.projectId, taskId: task.id, actorId: req.user!.id, at: new Date().toISOString() });
      await enqueueWebhookDeliveries(jobQueue, store, buildWebhookEvent({ id: randomUUID(), type: 'comment.added', organizationId: task.organizationId, projectId: task.projectId, taskId: task.id, actorId: req.user!.id, data: taskEventData(task) }));
      if (task.assigneeId) {
        await enqueueNotification(jobQueue, notificationData(task, req.user!.id, 'comment_added', task.assigneeId, `New comment on ${task.title}`, req.body.body));
      }
      ok(res, c, 201);
    } catch (e) { next(e); }
  });
  r.get('/tasks/:taskId/comments', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      ok(res, await store.listComments(task.id));
    } catch (e) { next(e); }
  });

  // Attachments — metadata only (Step 2). No file bytes are stored; the
  // storageKey is a placeholder the object-storage integration (Assessment 08)
  // will resolve. Size/type are validated here, before anything is recorded.
  r.post('/tasks/:taskId/attachments', validateBody(attachmentSchema), async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, WRITE_ROLES);
      const a = await store.createAttachment({
        taskId: task.id, organizationId: task.organizationId,
        fileName: req.body.fileName,
        storageKey: req.body.storageKey ?? `attachments/${task.id}/${randomUUID()}-${req.body.fileName}`,
        contentType: req.body.contentType, sizeBytes: req.body.sizeBytes, uploadedBy: req.user!.id,
      });
      ok(res, a, 201);
    } catch (e) { next(e); }
  });
  r.get('/tasks/:taskId/attachments', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      ok(res, await store.listAttachments(task.id));
    } catch (e) { next(e); }
  });
  r.get('/tasks/:taskId/attachments/:attachmentId', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      const a = await store.findAttachmentById(param(req, 'attachmentId'));
      if (!a || a.taskId !== task.id) throw notFound();
      ok(res, a);
    } catch (e) { next(e); }
  });
  // Attachment bytes (Assessment 08, Part A). The metadata record must
  // already exist (created via POST /attachments, Step 2); this endpoint
  // stores the actual file bytes under
  // `attachments/<taskId>/<attachmentId>-<fileName>` and updates the
  // record with storageKey/sizeBytes/contentType. Any member may upload
  // (same WRITE_ROLES rule as metadata creation). 10MB limit + allowlist
  // (png/jpeg/webp/pdf/txt/csv/docx) are enforced with 400s.
  r.post('/tasks/:taskId/attachments/:attachmentId/upload', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, WRITE_ROLES);
      const a = await store.findAttachmentById(param(req, 'attachmentId'));
      if (!a || a.taskId !== task.id) throw notFound();
      try {
        await new Promise<void>((resolve, reject) => {
          attachmentUpload.single('file')(req, res, (err: unknown) => (err ? reject(err) : resolve()));
        });
      } catch (e: unknown) {
        if ((e as { code?: string }).code === 'LIMIT_FILE_SIZE') {
          throw new ApiError(400, 'ATTACHMENT_TOO_LARGE', `Attachment must be at most ${MAX_ATTACHMENT_BYTES} bytes`);
        }
        throw badRequest('File upload failed');
      }
      const file = (req as AuthedRequest & { file?: Express.Multer.File }).file;
      if (!file) throw badRequest('A file field named "file" is required');
      if (!(ALLOWED_ATTACHMENT_TYPES as readonly string[]).includes(file.mimetype)) {
        throw new ApiError(400, 'UNSUPPORTED_FILE_TYPE', `File type not allowed: ${file.mimetype}`);
      }
      const storageKey = `attachments/${task.id}/${a.id}-${a.fileName}`;
      try {
        await storage.put(storageKey, file.buffer, file.mimetype);
      } catch (e) {
        console.log(JSON.stringify({ level: 'error', message: 'Failed to store attachment bytes', attachmentId: a.id, error: String(e) }));
        throw new ApiError(500, 'STORAGE_ERROR', 'Could not store attachment bytes');
      }
      const updated = await store.updateAttachment(a.id, { storageKey, sizeBytes: file.size, contentType: file.mimetype });
      ok(res, updated);
    } catch (e) { next(e); }
  });
  r.get('/tasks/:taskId/attachments/:attachmentId/download', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      const a = await store.findAttachmentById(param(req, 'attachmentId'));
      if (!a || a.taskId !== task.id) throw notFound();
      if (a.sizeBytes == null) {
        throw new ApiError(404, 'ATTACHMENT_BYTES_NOT_FOUND', 'This attachment has no stored bytes yet (metadata only)');
      }
      const bytes = await storage.get(a.storageKey);
      if (!bytes) {
        throw new ApiError(404, 'ATTACHMENT_BYTES_NOT_FOUND', 'Attachment bytes not found');
      }
      res.setHeader('Content-Type', a.contentType ?? 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${a.fileName.replace(/"/g, '')}"`);
      res.status(200).send(bytes);
    } catch (e) { next(e); }
  });
  r.delete('/tasks/:taskId/attachments/:attachmentId', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, MANAGE_ROLES);
      const a = await store.findAttachmentById(param(req, 'attachmentId'));
      if (!a || a.taskId !== task.id) throw notFound();
      // Best-effort: delete the stored bytes too. A missing/gone object
      // must never fail the metadata delete.
      try { await storage.delete(a.storageKey); } catch (e) {
        console.log(JSON.stringify({ level: 'error', message: 'Failed to delete attachment bytes (best-effort)', attachmentId: a.id, error: String(e) }));
      }
      await store.deleteAttachment(a.id);
      ok(res, { deleted: true, id: a.id });
    } catch (e) { next(e); }
  });
  return r;
}
