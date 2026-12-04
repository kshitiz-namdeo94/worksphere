import { Router } from 'express';
import { forbidden, notFound, ok } from '../errors';
import { auth, type AuthedRequest } from '../middleware/auth';
import { param, parsePagination, validateBody } from '../middleware/validate';
import { commentSchema, taskSchema, taskUpdateSchema } from '../validation/schemas';
import { paginate, type Store } from '../db/types';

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

/** Projects (flat) + tasks + comments. Tenant check on EVERY route via the resource's organisation. */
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
      const all = await store.listTasks(project.id, req.query.status ? { status: String(req.query.status) } : undefined);
      const { data, pagination } = paginate(all, page, limit);
      ok(res, data, 200, pagination);
    } catch (e) { next(e); }
  });

  // Single task — version comes from body.version or If-Match header
  r.get('/tasks/:taskId', async (req: AuthedRequest, res, next) => {
    try { ok(res, await loadTaskOr403(store, req)); } catch (e) { next(e); }
  });
  r.patch('/tasks/:taskId', validateBody(taskUpdateSchema), async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
      const expected = req.body.version ?? Number(req.headers['if-match']);
      const { version: _v, ...patch } = req.body;
      const updated = await store.updateTaskOptimistic(task.id, expected, patch);
      await store.createActivity({ organizationId: task.organizationId, actorId: req.user!.id, entityType: 'task', entityId: task.id, action: 'updated', changes: { before: { version: task.version }, after: { version: updated.version } } });
      ok(res, updated);
    } catch (e) { next(e); }
  });

  // Comments
  r.post('/tasks/:taskId/comments', validateBody(commentSchema), async (req: AuthedRequest, res, next) => {
    try {
      const task = await loadTaskOr403(store, req);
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
  return r;
}
