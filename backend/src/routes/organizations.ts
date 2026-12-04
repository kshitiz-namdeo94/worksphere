import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { forbidden, notFound, ok } from '../errors';
import { auth, type AuthedRequest } from '../middleware/auth';
import { MANAGE_ROLES, OWNER_ROLES, requireOrgMember, requireOrgRole } from '../middleware/tenant';
import { param, parsePagination, validateBody } from '../middleware/validate';
import { invitationSchema, milestoneSchema, orgSchema, projectSchema, projectUpdateSchema } from '../validation/schemas';
import { paginate, type ProjectFilter, type Store } from '../db/types';
import { getRealtime, type RealtimePayload } from '../realtime';

/** Best-effort realtime emit — a failed emit must never break the HTTP response. */
function emitToProject(projectId: string, event: string, payload: RealtimePayload): void {
  try { getRealtime().emitToProject(projectId, event, payload); } catch { /* best-effort */ }
}

/** Organisations, invitations, projects, milestones — all tenant-checked.
 *  Role rules (Assessment 04): auditor is read-only; invitations, project
 *  creation and milestones need org_owner/project_manager; deleting a
 *  project needs org_owner. See middleware/tenant.ts for the matrix. */
export function orgRoutes(store: Store): Router {
  const r = Router();
  r.use(auth);

  r.post('/', validateBody(orgSchema), async (req: AuthedRequest, res, next) => {
    try {
      const org = await store.createOrg(req.body.name, req.body.slug, req.user!.id);
      await store.createActivity({ organizationId: org.id, actorId: req.user!.id, entityType: 'organization', entityId: org.id, action: 'created' });
      ok(res, org, 201);
    } catch (e) { next(e); }
  });
  r.get('/', async (req: AuthedRequest, res, next) => {
    try { ok(res, await store.listOrgsForUser(req.user!.id)); } catch (e) { next(e); }
  });

  const member = requireOrgMember(store, (req) => param(req, 'orgId'));
  const manage = requireOrgRole(store, (req) => param(req, 'orgId'), MANAGE_ROLES);
  const ownerOnly = requireOrgRole(store, (req) => param(req, 'orgId'), OWNER_ROLES);
  r.get('/:orgId', member, async (req, res, next) => {
    try { const org = await store.findOrgById(param(req, 'orgId')); if (!org) return next(notFound()); ok(res, org); } catch (e) { next(e); }
  });

  // Invitations — org_owner / project_manager only (a plain member cannot invite).
  r.post('/:orgId/invitations', manage, validateBody(invitationSchema), async (req: AuthedRequest, res, next) => {
    try {
      const token = randomBytes(24).toString('hex');
      const inv = await store.createInvitation({
        organizationId: param(req, 'orgId'), email: req.body.email, role: req.body.role,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(), invitedBy: req.user!.id,
      });
      // The raw token is returned once here so the inviter can share it; it is
      // never stored. In production this would be emailed (Assessment 08).
      ok(res, { ...inv, token }, 201);
    } catch (e) { next(e); }
  });
  r.get('/:orgId/invitations', member, async (req, res, next) => {
    try { ok(res, await store.listInvitations(param(req, 'orgId'))); } catch (e) { next(e); }
  });

  // Projects — create needs org_owner/project_manager; list is any member.
  r.post('/:orgId/projects', manage, validateBody(projectSchema), async (req: AuthedRequest, res, next) => {
    try {
      const project = await store.createProject(param(req, 'orgId'), req.body.name, req.body.description, req.user!.id);
      await store.createActivity({ organizationId: param(req, 'orgId'), actorId: req.user!.id, entityType: 'project', entityId: project.id, action: 'created', changes: { name: project.name } });
      ok(res, project, 201);
    } catch (e) { next(e); }
  });
  r.get('/:orgId/projects', member, async (req, res, next) => {
    try {
      const { page, limit } = parsePagination(req);
      const filter: ProjectFilter = {
        search: req.query.search ? String(req.query.search) : undefined,
        status: req.query.status ? String(req.query.status) : undefined,
        sortBy: req.query.sortBy === 'name' ? 'name' : 'created_at',
        sortOrder: req.query.sortOrder === 'asc' ? 'asc' : 'desc',
      };
      const all = await store.listProjects(param(req, 'orgId'), filter);
      const { data, pagination } = paginate(all, page, limit);
      ok(res, data, 200, pagination);
    } catch (e) { next(e); }
  });
  r.patch('/:orgId/projects/:projectId', manage, validateBody(projectUpdateSchema), async (req: AuthedRequest, res, next) => {
    try {
      const project = await store.findProjectById(param(req, 'projectId'));
      if (!project || project.organizationId !== param(req, 'orgId')) return next(forbidden());
      const updated = await store.updateProject(project.id, req.body);
      await store.createActivity({ organizationId: project.organizationId, actorId: req.user!.id, entityType: 'project', entityId: project.id, action: 'updated', changes: { name: updated.name, status: updated.status } });
      emitToProject(project.id, 'project:updated', { organizationId: project.organizationId, projectId: project.id, actorId: req.user!.id, at: new Date().toISOString() });
      ok(res, updated);
    } catch (e) { next(e); }
  });
  r.delete('/:orgId/projects/:projectId', ownerOnly, async (req: AuthedRequest, res, next) => {
    try {
      const project = await store.findProjectById(param(req, 'projectId'));
      if (!project || project.organizationId !== param(req, 'orgId')) return next(forbidden());
      await store.deleteProject(project.id);
      await store.createActivity({ organizationId: project.organizationId, actorId: req.user!.id, entityType: 'project', entityId: project.id, action: 'deleted', changes: { name: project.name } });
      ok(res, { deleted: true, id: project.id });
    } catch (e) { next(e); }
  });

  // Milestones (nested under a project — tenant check via the project)
  r.post('/:orgId/projects/:projectId/milestones', manage, validateBody(milestoneSchema), async (req: AuthedRequest, res, next) => {
    try {
      const project = await store.findProjectById(param(req, 'projectId'));
      if (!project || project.organizationId !== param(req, 'orgId')) return next(forbidden());
      const m = await store.createMilestone(param(req, 'orgId'), project.id, req.body.title, req.body.dueDate);
      ok(res, m, 201);
    } catch (e) { next(e); }
  });
  r.get('/:orgId/projects/:projectId/milestones', member, async (req, res, next) => {
    try {
      const project = await store.findProjectById(param(req, 'projectId'));
      if (!project || project.organizationId !== param(req, 'orgId')) return next(forbidden());
      ok(res, await store.listMilestones(project.id));
    } catch (e) { next(e); }
  });

  // Activity / audit for an org — filterable by actor and entity (Step 2).
  r.get('/:orgId/activity', member, async (req, res, next) => {
    try {
      ok(res, await store.listActivity(param(req, 'orgId'), 50, {
        actorId: req.query.actorId ? String(req.query.actorId) : undefined,
        entityType: req.query.entityType ? String(req.query.entityType) : undefined,
        entityId: req.query.entityId ? String(req.query.entityId) : undefined,
      }));
    } catch (e) { next(e); }
  });
  return r;
}
