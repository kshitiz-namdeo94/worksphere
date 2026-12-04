import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { ApiError, badRequest, notFound, ok, unauthorized } from '../errors';
import type { JobQueue } from '../jobs/queues';
import { auth, type AuthedRequest } from '../middleware/auth';
import { OWNER_ROLES, requireOrgRole } from '../middleware/tenant';
import { param } from '../middleware/validate';
import type { Store, Task } from '../db/types';
import {
  buildWebhookEvent,
  isWebhookEventType,
  verifyWebhook,
  WEBHOOK_EVENT_TYPES,
  type WebhookDeliveryJobData,
  type WebhookEventPayload,
  type WebhookEventType,
} from '../integrations/webhooks';

/**
 * Webhooks (Assessment 08, Part B).
 *
 * Outbound: org_owner-only CRUD under /api/v1/organizations/:orgId/webhooks.
 * The secret is generated server-side and returned ONCE on creation; list
 * responses never include it. Task/comment events enqueue one
 * `webhook-delivery` job per subscribed webhook (see enqueueWebhookDeliveries).
 *
 * Inbound: POST /api/v1/webhooks/incoming — NO JWT. Authenticated by HMAC
 * (X-WorkSphere-Signature over the RAW body, shared secret
 * WEBHOOK_INBOUND_SECRET read from env at request time). The route must be
 * mounted with express.raw() BEFORE the global express.json() (see app.ts),
 * so req.body is a Buffer here. Replayed event ids are deduped by
 * `storeInboundEvent` / `hasInboundEvent` and never processed twice.
 */

function publicWebhook(w: { id: string; organizationId: string; url: string; events: string[]; createdAt: string }) {
  return { id: w.id, organizationId: w.organizationId, url: w.url, events: w.events, createdAt: w.createdAt };
}

function validateSubscriptionBody(body: unknown): { url: string; events: WebhookEventType[] } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.url !== 'string' || b.url.trim() === '') throw badRequest('url is required');
  let parsed: URL;
  try {
    parsed = new URL(b.url);
  } catch {
    throw badRequest('url must be a valid http(s) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw badRequest('url must use http or https');
  }
  if (!Array.isArray(b.events) || b.events.length === 0) {
    throw badRequest('events must be a non-empty array');
  }
  const events = b.events as unknown[];
  if (!events.every(isWebhookEventType)) {
    throw badRequest(`events must be a subset of ${WEBHOOK_EVENT_TYPES.join(', ')}`);
  }
  return { url: b.url, events: events as WebhookEventType[] };
}

/** Enqueue one `webhook-delivery` job per webhook subscribed to this event. Best-effort: a queue failure never fails the triggering request. */
export async function enqueueWebhookDeliveries(
  jobQueue: JobQueue | undefined,
  store: Store,
  event: WebhookEventPayload,
): Promise<void> {
  if (!jobQueue) return;
  let webhooks;
  try {
    webhooks = await store.listWebhooks(event.organizationId);
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', message: 'Failed to list webhooks for delivery', error: String(e) }));
    return;
  }
  for (const webhook of webhooks.filter((w) => w.events.includes(event.type))) {
    const data: WebhookDeliveryJobData = {
      webhookId: webhook.id,
      event,
      idempotencyKey: `webhook:${webhook.id}:${event.id}`,
    };
    try {
      await jobQueue.enqueue('notifications', 'webhook-delivery', { ...data }, { jobId: data.idempotencyKey, attempts: 3 });
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', message: 'Failed to enqueue webhook-delivery job', jobId: data.idempotencyKey, error: String(e) }));
    }
  }
}

/** Small, secret-free event data for a task. */
export function taskEventData(task: Task): { taskId: string; title: string; status: string; version: number } {
  return { taskId: task.id, title: task.title, status: task.status, version: task.version };
}

export function webhookRoutes(store: Store, jobQueue?: JobQueue): Router {
  const r = Router();
  r.use(auth);
  const ownerOnly = requireOrgRole(store, (req) => param(req, 'orgId'), OWNER_ROLES);

  r.post('/:orgId/webhooks', ownerOnly, async (req: AuthedRequest, res, next) => {
    try {
      const { url, events } = validateSubscriptionBody(req.body);
      const secret = randomBytes(32).toString('hex');
      const webhook = await store.createWebhook({ organizationId: param(req, 'orgId'), url, events, secret });
      // Secret returned ONCE, on creation only.
      ok(res, webhook, 201);
    } catch (e) { next(e); }
  });

  r.get('/:orgId/webhooks', ownerOnly, async (req: AuthedRequest, res, next) => {
    try {
      const webhooks = await store.listWebhooks(param(req, 'orgId'));
      ok(res, webhooks.map(publicWebhook));
    } catch (e) { next(e); }
  });

  r.delete('/:orgId/webhooks/:webhookId', ownerOnly, async (req: AuthedRequest, res, next) => {
    try {
      const webhook = await store.findWebhookById(param(req, 'webhookId'));
      if (!webhook || webhook.organizationId !== param(req, 'orgId')) throw notFound('Webhook not found');
      await store.deleteWebhook(webhook.id);
      ok(res, { deleted: true, id: webhook.id });
    } catch (e) { next(e); }
  });

  return r;
}

export function inboundWebhookRoutes(store: Store): Router {
  const r = Router();

  r.post('/incoming', async (req, res, next) => {
    try {
      // Read at REQUEST time (not import time) so the secret can be set,
      // rotated or unset without restarting, and tests can toggle it.
      const secret = process.env.WEBHOOK_INBOUND_SECRET;
      if (!secret) {
        throw new ApiError(503, 'WEBHOOK_NOT_CONFIGURED', 'Inbound webhooks are not configured');
      }
      const rawBody: Buffer = Buffer.isBuffer(req.body)
        ? req.body
        : typeof req.body === 'string'
          ? Buffer.from(req.body, 'utf8')
          : Buffer.from(JSON.stringify(req.body ?? ''), 'utf8');
      const signature = req.headers['x-worksphere-signature'];
      const presented = Array.isArray(signature) ? signature[0] : signature;
      if (!verifyWebhook(secret, rawBody, presented)) {
        throw unauthorized('Invalid webhook signature');
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      } catch {
        throw badRequest('Request body must be valid JSON');
      }
      if (typeof body.id !== 'string' || body.id === '' || typeof body.type !== 'string' || body.type === '') {
        throw badRequest('Webhook event must contain a string id and a string type');
      }
      const eventId = body.id;
      // Dedup: a replayed id is acknowledged but never processed twice.
      if (await store.hasInboundEvent(eventId)) {
        ok(res, { deduped: true });
        return;
      }
      await store.storeInboundEvent({ eventId, type: body.type, payload: body });
      const orgId = typeof body.organizationId === 'string' ? body.organizationId : undefined;
      if (orgId && (await store.findOrgById(orgId))) {
        await store.createActivity({
          organizationId: orgId,
          actorId: null,
          entityType: 'webhook_event',
          entityId: eventId,
          action: body.type,
          changes: { type: body.type },
        });
      }
      ok(res, { deduped: false });
    } catch (e) { next(e); }
  });

  return r;
}
