import { Router } from 'express';
import { notFound, ok } from '../errors';
import { auth, type AuthedRequest } from '../middleware/auth';
import { requireOrgMember } from '../middleware/tenant';
import { param } from '../middleware/validate';
import type { Store, Task } from '../db/types';
import { analyticsUnavailable, type AnalyticsClient, type AnalyticsKind, type AnalyticsTaskInput } from '../services/analytics';

const KINDS: AnalyticsKind[] = ['project-health', 'workload', 'cycle-time', 'delivery'];

/** Date part (YYYY-MM-DD) of an ISO timestamp, or null. */
function datePart(iso: string | null | undefined): string | null {
  return iso ? iso.slice(0, 10) : null;
}

/**
 * Map a store Task to what the analytics service expects. The store has no
 * completed_at, so a done task's updatedAt date part is used as the
 * completion-date proxy; anything not done has completed_at null.
 */
export function toAnalyticsTask(task: Task): AnalyticsTaskInput {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    assignee: task.assigneeId ?? null,
    due_date: datePart(task.dueDate),
    created_at: datePart(task.createdAt),
    completed_at: task.status === 'done' ? datePart(task.updatedAt) : null,
  };
}

/** GET /api/v1/organizations/:orgId/analytics/<kind> — any org member (auditor included, these are GETs). */
export function analyticsRoutes(store: Store, client: AnalyticsClient): Router {
  const r = Router();
  r.use(auth);
  const member = requireOrgMember(store, (req) => param(req, 'orgId'));

  for (const kind of KINDS) {
    r.get(`/:orgId/analytics/${kind}`, member, async (req: AuthedRequest, res, next) => {
      try {
        const orgId = param(req, 'orgId');
        const org = await store.findOrgById(orgId);
        if (!org) return next(notFound());
        const projects = await store.listProjects(orgId);
        const tasks: AnalyticsTaskInput[] = [];
        for (const project of projects) {
          for (const task of await store.listTasks(project.id)) tasks.push(toAnalyticsTask(task));
        }
        let data: unknown;
        try {
          data = await client.fetchAnalytics(kind, tasks);
        } catch {
          // Never leak the underlying failure (or a stack trace) to the client.
          return next(analyticsUnavailable());
        }
        ok(res, data);
      } catch (e) { next(e); }
    });
  }
  return r;
}
