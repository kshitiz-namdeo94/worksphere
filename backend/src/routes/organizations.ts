import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { forbidden, notFound, ok } from '../errors';
import { auth, type AuthedRequest } from '../middleware/auth';
import { requireOrgMember } from '../middleware/tenant';
import { param, parsePagination, validateBody } from '../middleware/validate';
import { invitationSchema, milestoneSchema, orgSchema, projectSchema } from '../validation/schemas';
import { paginate, type Store } from '../db/types';

/** Organisations, invitations, projects, milestones — all tenant-checked. */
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
  r.get('/:orgId', member, async (req, res, next) => {
    try { const org = await store.findOrgById(param(req, 'orgId')); if (!org) return next(notFound()); ok(res, org); } catch (e) { next(e); }
  });

  // Invitations
  r.post('/:orgId/invitations', member, validateBody(invitationSchema), async (req: AuthedRequest, res, next) => {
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

  // Projects
  r.post('/:orgId/projects', member, validateBody(projectSchema), async (req: AuthedRequest, res, next) => {
    try {
      const project = await store.createProject(param(req, 'orgId'), req.body.name, req.body.description, req.user!.id);
      await store.createActivity({ organizationId: param(req, 'orgId'), actorId: req.user!.id, entityType: 'project', entityId: project.id, action: 'created', changes: { name: project.name } });
      ok(res, project, 201);
    } catch (e) { next(e); }
  });
  r.get('/:orgId/projects', member, async (req, res, next) => {
    try {
      const { page, limit } = parsePagination(req);
      ok(res, paginate(await store.listProjects(param(req, 'orgId')), page, limit).data, 200,
        paginate(await store.listProjects(param(req, 'orgId')), page, limit).pagination);
    } catch (e) { next(e); }
  });

  // Milestones (nested under a project — tenant check via the project)
  r.post('/:orgId/projects/:projectId/milestones', member, validateBody(milestoneSchema), async (req: AuthedRequest, res, next) => {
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

  // Activity / audit for an org
  r.get('/:orgId/activity', member, async (req, res, next) => {
    try { ok(res, await store.listActivity(param(req, 'orgId'), 50)); } catch (e) { next(e); }
  });
  return r;
}
