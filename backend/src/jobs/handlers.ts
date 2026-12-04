import type { Store } from '../db/types';
import type { JobHandler, JobHandlers } from './queues';

/**
 * Job handlers (Assessment 07).
 *
 * Both job names funnel into the same idempotent store: a `notification`
 * job and a `reminder` job each create one in-app notification record.
 * No email is sent here — email delivery is Assessment 08.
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

/** Build the handlers for a store. Used by the API (createJobQueue) and the standalone worker. */
export function createJobHandlers(store: Store): JobHandlers {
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
    return { stored: true };
  };

  const notification: JobHandler = async (data) =>
    storeNotification(data, typeForEvent((data as unknown as NotificationJobData).event));
  const reminder: JobHandler = async (data) => storeNotification(data, 'reminder');
  return { notification, reminder };
}
