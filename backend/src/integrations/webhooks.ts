import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Outbound + inbound webhook crypto (Assessment 08).
 *
 * Outbound: every event POSTed to a subscriber URL is signed with that
 * webhook's own secret (HMAC-SHA256 over the raw JSON body) and sent as
 * `X-WorkSphere-Signature: sha256=<hex>`. Receivers verify with
 * `verifyWebhook` — the same helper the inbound endpoint uses.
 *
 * Inbound: POST /api/v1/webhooks/incoming is authenticated the same way,
 * with the shared secret WEBHOOK_INBOUND_SECRET read from env at request
 * time. Nothing here ever logs or returns a secret.
 */

/** Event types a webhook subscription may ask for. */
export const WEBHOOK_EVENT_TYPES = ['task.created', 'task.updated', 'task.deleted', 'comment.added'] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export function isWebhookEventType(value: unknown): value is WebhookEventType {
  return typeof value === 'string' && (WEBHOOK_EVENT_TYPES as readonly string[]).includes(value);
}

/** HMAC-SHA256 hex of the raw body. The caller adds the `sha256=` prefix to the header. */
export function signWebhook(secret: string, rawBody: Buffer | string): string {
  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  return createHmac('sha256', secret).update(body).digest('hex');
}

/**
 * Timing-safe signature check. Accepts `sha256=<hex>` and bare hex.
 * Returns false (never throws) for a missing, malformed or mismatched signature.
 */
export function verifyWebhook(secret: string, rawBody: Buffer | string, signature: string | undefined | null): boolean {
  if (!secret || !signature) return false;
  const presented = signature.startsWith('sha256=') ? signature.slice('sha256='.length) : signature;
  if (!/^[0-9a-fA-F]+$/.test(presented)) return false;
  const expected = signWebhook(secret, rawBody);
  const a = Buffer.from(presented.toLowerCase(), 'utf8');
  const b = Buffer.from(expected.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Outbound event payload — small, and free of secrets. */
export interface WebhookEventPayload {
  /** Fresh randomUUID per domain event; also the delivery idempotency key suffix. */
  id: string;
  type: WebhookEventType;
  organizationId: string;
  projectId: string;
  taskId?: string;
  actorId: string;
  /** ISO timestamp of the domain event. */
  at: string;
  data: { taskId?: string; title?: string; status?: string; version?: number };
}

export function buildWebhookEvent(input: {
  id: string;
  type: WebhookEventType;
  organizationId: string;
  projectId: string;
  taskId?: string;
  actorId: string;
  at?: string;
  data: { taskId?: string; title?: string; status?: string; version?: number };
}): WebhookEventPayload {
  const event: WebhookEventPayload = {
    id: input.id,
    type: input.type,
    organizationId: input.organizationId,
    projectId: input.projectId,
    actorId: input.actorId,
    at: input.at ?? new Date().toISOString(),
    data: input.data,
  };
  if (input.taskId) event.taskId = input.taskId;
  return event;
}

/** Payload carried by a `webhook-delivery` job on the `notifications` queue. */
export interface WebhookDeliveryJobData extends Record<string, unknown> {
  webhookId: string;
  /** The event to POST. The handler re-reads the webhook from the store for its URL + secret. */
  event: WebhookEventPayload;
  /** Deterministic key: `webhook:<webhookId>:<eventId>`. */
  idempotencyKey: string;
}
