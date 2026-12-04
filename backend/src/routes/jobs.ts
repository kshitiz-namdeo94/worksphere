import { Router } from 'express';
import { badRequest, notFound, ok } from '../errors';
import type { JobQueue } from '../jobs/queues';
import { QUEUE_NAMES } from '../jobs/queues';
import { auth, type AuthedRequest } from '../middleware/auth';
import { MANAGE_ROLES, OWNER_ROLES, requireOrgRole } from '../middleware/tenant';
import { param } from '../middleware/validate';
import type { Store } from '../db/types';

/**
 * Job queue admin (Assessment 07). Mounted under /api/v1/organizations.
 *  GET  /:orgId/jobs                — org_owner / project_manager: queue counts for both queues + failed jobs.
 *  POST /:orgId/jobs/:jobId/retry   — org_owner only: re-queue a failed job.
 * Errors use the standard { success:false, error:{code,message} } shape via the shared error handler.
 */
export function jobRoutes(store: Store, jobQueue: JobQueue): Router {
  const r = Router();
  r.use(auth);

  const manage = requireOrgRole(store, (req) => param(req, 'orgId'), MANAGE_ROLES);
  const ownerOnly = requireOrgRole(store, (req) => param(req, 'orgId'), OWNER_ROLES);

  r.get('/:orgId/jobs', manage, async (req: AuthedRequest, res, next) => {
    try {
      const [notifications, reminders] = await Promise.all([
        jobQueue.getCounts('notifications'),
        jobQueue.getCounts('reminders'),
      ]);
      const [failedNotifications, failedReminders] = await Promise.all([
        jobQueue.listFailed('notifications'),
        jobQueue.listFailed('reminders'),
      ]);
      ok(res, {
        queues: { notifications, reminders },
        failed: { notifications: failedNotifications, reminders: failedReminders },
      });
    } catch (e) { next(e); }
  });

  r.post('/:orgId/jobs/:jobId/retry', ownerOnly, async (req: AuthedRequest, res, next) => {
    try {
      const queue = typeof req.body?.queue === 'string' ? req.body.queue : 'notifications';
      if (!(QUEUE_NAMES as readonly string[]).includes(queue)) throw badRequest(`Unknown queue: ${queue}`);
      const jobId = param(req, 'jobId');
      const retried = await jobQueue.retryJob(queue, jobId);
      if (!retried) throw notFound('Job not found or not failed');
      ok(res, { retried: true, jobId, queue });
    } catch (e) { next(e); }
  });

  return r;
}
