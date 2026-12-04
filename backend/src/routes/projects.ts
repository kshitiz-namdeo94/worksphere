import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { badRequest, forbidden, notFound, ok } from '../errors';
import { auth, type AuthedRequest } from '../middleware/auth';
import { MANAGE_ROLES, WRITE_ROLES, getMemberRole } from '../middleware/tenant';
import { param, parsePagination, validateBody } from '../middleware/validate';
import { attachmentSchema, commentSchema, taskSchema, taskUpdateSchema } from '../validation/schemas';
import { paginate, type Role, type Store, type TaskFilter } from '../db/types';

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
export function projectRoutes(store: Store): Router {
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
      const updated = await store.updateTaskOptimistic(task.id, expected, patch);
      await store.createActivity({ organizationId: task.organizationId, actorId: req.user!.id, entityType: 'task', entityId: task.id, action: 'updated', changes: { before: { version: task.version }, after: { version: updated.version } } });
      ok(res, updated);
    } catch (e) { next(e); }
  });
  r.delete('/tasks/:taskId', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, MANAGE_ROLES);
      await store.deleteTask(task.id);
      await store.createActivity({ organizationId: task.organizationId, actorId: req.user!.id, entityType: 'task', entityId: task.id, action: 'deleted', changes: { title: task.title } });
      ok(res, { deleted: true, id: task.id });
    } catch (e) { next(e); }
  });

  // Comments
  r.post('/tasks/:taskId/comments', validateBody(commentSchema), async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, WRITE_ROLES);
      const c = await store.createComment(task.id, task.organizationId, req.user!.id, req.body.body);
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
  r.delete('/tasks/:taskId/attachments/:attachmentId', async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      await requireRole(store, req, task.organizationId, MANAGE_ROLES);
      const a = await store.findAttachmentById(param(req, 'attachmentId'));
      if (!a || a.taskId !== task.id) throw notFound();
      await store.deleteAttachment(a.id);
      ok(res, { deleted: true, id: a.id });
    } catch (e) { next(e); }
  });
  return r;
}
