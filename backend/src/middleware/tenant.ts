import type { NextFunction, Response } from 'express';
import { forbidden, notFound } from '../errors';
import type { Role, Store } from '../db/types';
import type { AuthedRequest } from './auth';

/**
 * Role matrix (Assessment 04). Auditor is read-only everywhere; mutations
 * need at least `member`. Destructive / org-level actions need more:
 *  - invite members, create project, create milestone: org_owner, project_manager
 *  - update project: org_owner, project_manager
 *  - delete project, delete task, delete attachment: org_owner (+ project_manager for task/attachment)
 * platform_admin is allowed everywhere it is a member.
 */
export const MANAGE_ROLES: Role[] = ['platform_admin', 'org_owner', 'project_manager'];
export const WRITE_ROLES: Role[] = ['platform_admin', 'org_owner', 'project_manager', 'member'];
export const OWNER_ROLES: Role[] = ['platform_admin', 'org_owner'];

export async function getMemberRole(store: Store, organizationId: string, userId: string): Promise<Role> {
  const membership = await store.getMembership(organizationId, userId);
  if (!membership) throw forbidden();
  return membership.role;
}

/** Require the caller to be a member of `orgId` with one of `allowed` roles. */
export function requireOrgRole(store: Store, getOrgId: (req: AuthedRequest) => string | undefined, allowed: Role[]) {
  return async (req: AuthedRequest, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const orgId = getOrgId(req);
      if (!orgId || !req.user) { next(forbidden()); return; }
      const role = await getMemberRole(store, orgId, req.user.id);
      if (!allowed.includes(role)) { next(forbidden('Your role does not allow this action')); return; }
      (req as AuthedRequest & { membership?: unknown }).membership = { organizationId: orgId, userId: req.user.id, role };
      next();
    } catch (e) { next(e); }
  };
}

/**
 * Tenant guard. `getOrgId` extracts the organisation from the request.
 * Non-members get 403. For resource-scoped routes the caller uses `forbidOr404`
 * (404) so existence of another tenant's resource is never leaked.
 */
export function requireOrgMember(store: Store, getOrgId: (req: AuthedRequest) => string | undefined, leakSafe = false) {
  return async (req: AuthedRequest, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const orgId = getOrgId(req);
      if (!orgId || !req.user) { next(leakSafe ? notFound() : forbidden()); return; }
      const membership = await store.getMembership(orgId, req.user.id);
      if (!membership) { next(leakSafe ? notFound() : forbidden()); return; }
      (req as AuthedRequest & { membership?: unknown }).membership = membership;
      next();
    } catch (e) { next(e); }
  };
}
