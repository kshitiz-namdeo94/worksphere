import type { Store } from '../db/types';
import { createEmailProvider, type EmailProvider } from '../integrations/email';
import { signWebhook, type WebhookDeliveryJobData } from '../integrations/webhooks';
import type { JobHandler, JobHandlers } from './queues';

/**
 * Job handlers (Assessment 07).
 *
 * Both job names funnel into the same idempotent store: a `notification`
 * job and a `reminder` job each create one in-app notification record.
 * Email (Assessment 08, Part A): after the in-app record is stored, the
 * handler ALSO sends an email via the email provider for task_created /
 * task_updated / comment_added / task_due_soon (the reminder job) — but
 * only when the recipient has an email address, and only once per
 * idempotencyKey (checked against the email outbox first). When SMTP is
 * not configured the provider is the log provider: the email is RECORDED
 * in the outbox, NOT sent, and never claimed as delivered.
 *
 * CAPSTONE RULE (two users updating the same task / retried jobs must not
 * produce duplicate notifications): the handler FIRST checks for an
 * existing notification with the same idempotencyKey for the same
 * recipient and skips the write when one exists. `storeNotification`
 * itself also dedups by idempotencyKey, so the rule holds even if the
 * check and the write race, or if the same job is processed twice.
 */

export type NotificationEvent = 'task_created' | 'task_updated' | 'comment_added' | 'task_due_soon';

/** Payload carried by every notification/reminder job. */
export interface NotificationJobData extends Record<string, unknown> {
  organizationId: string;
  projectId: string;
  taskId: string;
  actorId: string;
  event: NotificationEvent;
  recipientUserId: string;
  title: string;
  body: string;
  /** Stable key: `notif:task:<taskId>:v<version>:<event>:<recipientId>` (or `reminder:task:<taskId>`). */
  idempotencyKey: string;
  entityType?: string;
  entityId?: string;
}

function typeForEvent(event: NotificationEvent): string {
  switch (event) {
    case 'task_created': return 'task_assigned';
    case 'task_updated': return 'task_updated';
    case 'comment_added': return 'comment';
    case 'task_due_soon': return 'reminder';
  }
}

/** Options for createJobHandlers. `fetchImpl` lets tests inject a fake fetch; defaults to the global fetch. */
export interface JobHandlerOptions {
  fetchImpl?: typeof fetch;
  /** Override the email provider (tests pass a fake); defaults to createEmailProvider(store): real SMTP when configured, log provider otherwise. */
  emailProvider?: EmailProvider;
}

/** Events that also trigger an email (task_due_soon is the reminder job's event). */
const EMAIL_EVENTS: NotificationEvent[] = ['task_created', 'task_updated', 'comment_added', 'task_due_soon'];

/** Build the handlers for a store. Used by the API (createJobQueue) and the standalone worker. */
export function createJobHandlers(store: Store, options: JobHandlerOptions = {}): JobHandlers {
  const fetchImpl = options.fetchImpl ?? fetch;
  const emailProvider = options.emailProvider ?? createEmailProvider(store);
  /** Send the email for a stored notification, once per idempotencyKey. Never throws: a failed email must not fail the notification job. */
  const maybeSendEmail = async (d: NotificationJobData): Promise<string> => {
    if (!EMAIL_EVENTS.includes(d.event)) return 'skipped_event';
    const recipient = await store.findUserById(d.recipientUserId);
    if (!recipient || !recipient.email) return 'skipped_no_address';
    const emailKey = `${d.idempotencyKey}:email`;
    // Check-then-write (same pattern as Step 4): never send twice for one key.
    const already = (await store.listEmailOutbox(1000)).some((e) => e.idempotencyKey === emailKey);
    if (already) return 'deduped';
    try {
      const result = await emailProvider.send({
        to: recipient.email, subject: d.title, text: d.body, idempotencyKey: emailKey,
      });
      // Record the result in the outbox. The real providers record it
      // themselves; storeEmailOutbox dedups by idempotencyKey, so this is
      // a no-op for them and the record for providers that do not (fakes).
      await store.storeEmailOutbox({
        idempotencyKey: emailKey, to: recipient.email, subject: d.title,
        text: d.body, mode: result.mode, messageId: result.messageId,
      });
      return result.mode === 'smtp' ? 'sent' : 'logged';
    } catch (e) {
      console.log(JSON.stringify({
        level: 'error', message: 'Email send failed (in-app notification already stored)',
        idempotencyKey: emailKey, recipientUserId: d.recipientUserId, error: String(e),
      }));
      return 'failed';
    }
  };
  const storeNotification = async (data: Record<string, unknown>, type: string): Promise<unknown> => {
    const d = data as unknown as NotificationJobData;
    const existing = await store.listNotificationsForUser(d.recipientUserId, 1000);
    if (existing.some((n) => n.idempotencyKey === d.idempotencyKey)) {
      console.log(JSON.stringify({
        level: 'info', message: 'Duplicate notification skipped',
        idempotencyKey: d.idempotencyKey, recipientUserId: d.recipientUserId, type,
      }));
      return { deduped: true };
    }
    await store.storeNotification({
      organizationId: d.organizationId, userId: d.recipientUserId, type,
      title: d.title, body: d.body,
      entityType: d.entityType ?? 'task', entityId: d.entityId ?? d.taskId,
      idempotencyKey: d.idempotencyKey, event: d.event,
    });
    // Email AFTER the in-app record, so a failed email never loses the notification.
    const email = await maybeSendEmail(d);
    return { stored: true, email };
  };

  const notification: JobHandler = async (data) =>
    storeNotification(data, typeForEvent((data as unknown as NotificationJobData).event));
  const reminder: JobHandler = async (data) => storeNotification(data, 'reminder');

  /**
   * Outbound webhook delivery (Assessment 08, Part B). POSTs the JSON event
   * to the subscriber URL with a 5s timeout and an HMAC signature header.
   * The webhook (URL + secret) is re-read from the store, so a deleted
   * subscription is never delivered to. Any non-2xx response or network
   * error throws, so the queue retries (attempts=3) and then dead-letters
   * the job — a failed delivery is never reported as delivered.
   */
  const webhookDelivery: JobHandler = async (data) => {
    const d = data as unknown as WebhookDeliveryJobData;
    const webhook = await store.findWebhookById(d.webhookId);
    if (!webhook) return { skipped: true, reason: 'webhook_not_found' };
    const rawBody = Buffer.from(JSON.stringify(d.event), 'utf8');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetchImpl(webhook.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-WorkSphere-Signature': `sha256=${signWebhook(webhook.secret, rawBody)}`,
          'X-WorkSphere-Event-Id': d.event.id,
        },
        body: rawBody,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Webhook delivery failed with status ${res.status} for ${webhook.url}`);
      }
      return { delivered: true, status: res.status };
    } finally {
      clearTimeout(timeout);
    }
  };

  return { notification, reminder, 'webhook-delivery': webhookDelivery };
}
