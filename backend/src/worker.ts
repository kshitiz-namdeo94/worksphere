/**
 * Background worker (Assessment 07).
 *
 * Consumes the `notifications` and `reminders` queues and stores an
 * in-app notification record per job (no email is sent — email delivery
 * is Assessment 08). The handlers dedup by idempotencyKey, so a job
 * processed twice still creates exactly one notification.
 *
 * Run it with Redis:   REDIS_URL=redis://localhost:6379 npm run worker
 * Run it without Redis: it logs once and exits cleanly — it never fakes
 * delivery. The API process also runs the same handlers in-process when
 * REDIS_URL is set (see createJobQueue), so jobs are processed even
 * without this standalone worker; this process exists so delivery can
 * scale independently of the API.
 */
import { config } from './config';
import { getStore } from './db/store';
import { createJobQueue } from './jobs/queues';

async function main(): Promise<void> {
  if (!config.redisUrl) {
    console.log(JSON.stringify({ level: 'info', message: 'Worker: no REDIS_URL, nothing to process. Exiting.' }));
    return;
  }
  const store = getStore();
  const queue = createJobQueue(store);
  console.log(JSON.stringify({
    level: 'info', message: 'Worker started',
    notifications: await queue.getCounts('notifications'),
    reminders: await queue.getCounts('reminders'),
  }));
  const shutdown = async () => {
    await queue.close().catch(() => undefined);
    await store.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}
main().catch((err) => { console.error(err); process.exit(1); });
