import type { NextFunction, Response } from 'express';
import { forbidden, notFound } from '../errors';
import type { Store } from '../db/types';
import type { AuthedRequest } from './auth';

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
