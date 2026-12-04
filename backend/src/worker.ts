/**
 * Background worker (Assessment 07 skeleton, Step 1).
 * When REDIS_URL is set it connects a BullMQ queue and processes
 * `notification` jobs by logging them (no email is sent in Step 1).
 * Without Redis it logs once and exits cleanly — it never fakes delivery.
 */
import { Queue, Worker } from 'bullmq';
import { config } from './config';

async function main(): Promise<void> {
  if (!config.redisUrl) {
    console.log(JSON.stringify({ level: 'info', message: 'Worker: no REDIS_URL, nothing to process. Exiting.' }));
    return;
  }
  const queue = new Queue('notifications', { connection: { url: config.redisUrl } });
  const worker = new Worker(
    'notifications',
    async (job) => {
      console.log(JSON.stringify({ level: 'info', message: 'Processing notification job', jobId: job.id, data: job.data }));
      // TODO (Assessment 07/08): send via the email provider, idempotently.
      return { delivered: false, reason: 'email provider not yet integrated (Assessment 08)' };
    },
    { connection: { url: config.redisUrl } },
  );
  console.log(JSON.stringify({ level: 'info', message: 'Worker started', queue: await queue.getJobCounts() }));
  const shutdown = async () => { await worker.close(); await queue.close(); process.exit(0); };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}
main().catch((err) => { console.error(err); process.exit(1); });
