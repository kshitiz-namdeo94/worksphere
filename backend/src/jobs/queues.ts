import { randomUUID } from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import { config } from '../config';
import type { Store } from '../db/types';
import { createJobHandlers } from './handlers';

/**
 * Job queues (Assessment 07).
 *
 * Two queues: `notifications` (task created/updated, comments) and
 * `reminders` (task due soon). Jobs carry a stable, deterministic jobId /
 * idempotencyKey, so enqueueing the same event twice never creates a
 * second job or a second notification — this is the capstone
 * no-duplicate rule.
 *
 * Which implementation runs is picked by `createJobQueue`:
 *  - REDIS_URL set    -> BullMQQueue (production): real Redis-backed
 *    queues, attempts=3 with exponential backoff, a `dead_letter` queue.
 *  - REDIS_URL unset  -> InMemoryQueue (dev/test ONLY): jobs run
 *    in-process, asynchronously, with the same dedup / retry / failed
 *    semantics. It is NOT durable, NOT shared between processes, and
 *    must never be used in production — production uses Redis/BullMQ.
 */

export type JobHandler = (
  data: Record<string, unknown>,
  job: { id: string; name: string; attemptsMade: number },
) => Promise<unknown>;
export type JobHandlers = Record<string, JobHandler>;

export interface EnqueueOptions {
  /** Stable id — enqueueing the same id twice returns the existing job with deduped: true. */
  jobId?: string;
  /** Delay before the first attempt (used by reminders). */
  delayMs?: number;
  /** Max attempts including the first (default 3). */
  attempts?: number;
}
export interface QueueCounts { waiting: number; active: number; completed: number; failed: number; delayed: number; }
export interface FailedJobInfo { id: string; name: string; attemptsMade: number; failedReason: string; state: string; }

export const QUEUE_NAMES = ['notifications', 'reminders'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];
export const DEFAULT_ATTEMPTS = 3;

export interface JobQueue {
  enqueue(queueName: string, jobName: string, data: Record<string, unknown>, opts?: EnqueueOptions): Promise<{ id: string; deduped: boolean }>;
  getCounts(queueName: string): Promise<QueueCounts>;
  listFailed(queueName: string): Promise<FailedJobInfo[]>;
  /** Re-queue a failed job. Returns false when the job is not found or not failed. */
  retryJob(queueName: string, jobId: string): Promise<boolean>;
  close(): Promise<void>;
}

function logJob(level: 'info' | 'error', message: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ level, message, ...fields }));
}

/* ------------------------------------------------------------------ */
/* In-memory queue — dev/test only (see the header comment).           */
/* ------------------------------------------------------------------ */

type InMemoryJobState = 'waiting' | 'active' | 'completed' | 'failed' | 'delayed';
interface InMemoryJob {
  id: string; queueName: string; name: string; data: Record<string, unknown>;
  attemptsMade: number; maxAttempts: number; state: InMemoryJobState;
  failedReason?: string; timer?: NodeJS.Timeout;
}
/** Base retry delay; doubled after each failed attempt (exponential backoff). Kept small so tests run fast. */
const RETRY_BASE_DELAY_MS = 50;

export class InMemoryQueue implements JobQueue {
  private jobs = new Map<string, InMemoryJob>();
  private closed = false;

  /** `handlers` is kept by reference, so tests may swap behaviour between attempts. */
  constructor(private handlers: JobHandlers) {}

  async enqueue(queueName: string, jobName: string, data: Record<string, unknown>, opts: EnqueueOptions = {}): Promise<{ id: string; deduped: boolean }> {
    const id = opts.jobId ?? randomUUID();
    const existing = this.jobs.get(id);
    if (existing) return { id: existing.id, deduped: true };
    const job: InMemoryJob = {
      id, queueName, name: jobName, data,
      attemptsMade: 0, maxAttempts: opts.attempts ?? DEFAULT_ATTEMPTS,
      state: opts.delayMs && opts.delayMs > 0 ? 'delayed' : 'waiting',
    };
    this.jobs.set(id, job);
    this.schedule(job, opts.delayMs ?? 0);
    return { id, deduped: false };
  }

  async getCounts(queueName: string): Promise<QueueCounts> {
    const counts: QueueCounts = { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 };
    for (const job of this.jobs.values()) {
      if (job.queueName === queueName) counts[job.state] += 1;
    }
    return counts;
  }

  async listFailed(queueName: string): Promise<FailedJobInfo[]> {
    return [...this.jobs.values()]
      .filter((j) => j.queueName === queueName && j.state === 'failed')
      .map((j) => ({ id: j.id, name: j.name, attemptsMade: j.attemptsMade, failedReason: j.failedReason ?? '', state: 'failed' }));
  }

  async retryJob(queueName: string, jobId: string): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.queueName !== queueName || job.state !== 'failed') return false;
    job.attemptsMade = 0;
    job.failedReason = undefined;
    job.state = 'waiting';
    this.schedule(job, 0);
    return true;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const job of this.jobs.values()) {
      if (job.timer) clearTimeout(job.timer);
    }
  }

  private schedule(job: InMemoryJob, delayMs: number): void {
    if (this.closed) return;
    job.timer = setTimeout(() => void this.run(job), delayMs);
    // Don't hold the process (or jest) open for a delayed reminder that may fire hours from now.
    job.timer.unref?.();
  }

  private async run(job: InMemoryJob): Promise<void> {
    if (this.closed || job.state === 'completed') return;
    job.state = 'active';
    job.attemptsMade += 1;
    const fields = { queue: job.queueName, jobId: job.id, name: job.name, attemptsMade: job.attemptsMade };
    logJob('info', 'Job started', fields);
    try {
      const handler = this.handlers[job.name];
      if (!handler) throw new Error(`No handler registered for job "${job.name}"`);
      await handler(job.data, { id: job.id, name: job.name, attemptsMade: job.attemptsMade });
      job.state = 'completed';
      logJob('info', 'Job succeeded', fields);
    } catch (err) {
      job.failedReason = err instanceof Error ? err.message : String(err);
      const failedFields = { ...fields, failedReason: job.failedReason };
      if (job.attemptsMade < job.maxAttempts) {
        job.state = 'delayed';
        logJob('info', 'Job failed, will retry', failedFields);
        this.schedule(job, RETRY_BASE_DELAY_MS * 2 ** (job.attemptsMade - 1));
      } else {
        job.state = 'failed';
        logJob('error', 'Job failed', failedFields);
        // Dead-lettering, in-memory flavour: the job stays in the failed
        // list (visible via listFailed / GET /jobs) and a dead-letter
        // JSON line is logged. There is no separate durable store here —
        // the BullMQ implementation below uses a real `dead_letter` queue.
        logJob('error', 'Job dead-lettered', failedFields);
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* BullMQ queue — production (REDIS_URL set).                          */
/* ------------------------------------------------------------------ */

export class BullMQQueue implements JobQueue {
  private queues = new Map<string, Queue>();
  private workers = new Map<string, Worker>();
  private deadLetter: Queue;

  constructor(private handlers: JobHandlers) {
    const connection = { url: config.redisUrl };
    this.deadLetter = new Queue('dead_letter', { connection });
    for (const name of QUEUE_NAMES) {
      const queue = new Queue(name, { connection });
      this.queues.set(name, queue);
      const worker = new Worker(name, async (job) => this.process(job), { connection, concurrency: 5 });
      worker.on('failed', (job, err) => void this.onFailed(name, job, err));
      worker.on('error', (err) => logJob('error', 'Worker error', { queue: name, error: String(err) }));
      this.workers.set(name, worker);
    }
  }

  private getQueue(queueName: string): Queue {
    const q = this.queues.get(queueName);
    if (!q) throw new Error(`Unknown queue: ${queueName}`);
    return q;
  }

  private async process(job: Job): Promise<unknown> {
    const fields = { queue: job.queueName, jobId: String(job.id), name: job.name, attemptsMade: job.attemptsMade };
    logJob('info', 'Job started', fields);
    const handler = this.handlers[job.name];
    if (!handler) throw new Error(`No handler registered for job "${job.name}"`);
    const result = await handler(job.data as Record<string, unknown>, { id: String(job.id), name: job.name, attemptsMade: job.attemptsMade });
    logJob('info', 'Job succeeded', fields);
    return result;
  }

  private async onFailed(queueName: string, job: Job | undefined, err: Error): Promise<void> {
    if (!job) return;
    const fields = { queue: queueName, jobId: String(job.id), name: job.name, attemptsMade: job.attemptsMade, failedReason: err.message };
    logJob('error', 'Job failed', fields);
    if (job.attemptsMade >= (job.opts.attempts ?? 1)) {
      logJob('error', 'Job dead-lettered', fields);
      await this.deadLetter
        .add('dead_letter', { queue: queueName, jobId: String(job.id), name: job.name, data: job.data, failedReason: err.message, attemptsMade: job.attemptsMade })
        .catch((e: unknown) => logJob('error', 'Failed to write dead-letter job', { ...fields, error: String(e) }));
    }
  }

  async enqueue(queueName: string, jobName: string, data: Record<string, unknown>, opts: EnqueueOptions = {}): Promise<{ id: string; deduped: boolean }> {
    const queue = this.getQueue(queueName);
    const jobId = opts.jobId;
    if (jobId) {
      const existing = await queue.getJob(jobId);
      if (existing) return { id: String(existing.id), deduped: true };
    }
    try {
      const job = await queue.add(jobName, data, {
        jobId,
        delay: opts.delayMs,
        attempts: opts.attempts ?? DEFAULT_ATTEMPTS,
        backoff: { type: 'exponential', delay: 1000 },
      });
      return { id: String(job.id), deduped: false };
    } catch (err) {
      // Race: another producer added the same jobId between the check and the add.
      if (jobId && String(err).includes('already exists')) {
        const existing = await queue.getJob(jobId);
        if (existing) return { id: String(existing.id), deduped: true };
      }
      throw err;
    }
  }

  async getCounts(queueName: string): Promise<QueueCounts> {
    const c = await this.getQueue(queueName).getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
    return {
      waiting: c.waiting ?? 0, active: c.active ?? 0, completed: c.completed ?? 0,
      failed: c.failed ?? 0, delayed: c.delayed ?? 0,
    };
  }

  async listFailed(queueName: string): Promise<FailedJobInfo[]> {
    const jobs = await this.getQueue(queueName).getFailed(0, 100);
    return jobs.map((j) => ({
      id: String(j.id), name: j.name, attemptsMade: j.attemptsMade,
      failedReason: j.failedReason ?? '', state: 'failed',
    }));
  }

  async retryJob(queueName: string, jobId: string): Promise<boolean> {
    const job = await this.getQueue(queueName).getJob(jobId);
    if (!job) return false;
    if ((await job.getState()) !== 'failed') return false;
    await job.retry();
    return true;
  }

  async close(): Promise<void> {
    for (const worker of this.workers.values()) await worker.close();
    for (const queue of this.queues.values()) await queue.close();
    await this.deadLetter.close();
  }
}

/**
 * Pick the queue implementation. The API and the worker both call this
 * with the store so the notification/reminder handlers are registered.
 * `extraHandlers` lets tests override or add handlers (they win over the built-ins).
 */
export function createJobQueue(store: Store, extraHandlers: JobHandlers = {}): JobQueue {
  const handlers = { ...createJobHandlers(store), ...extraHandlers };
  return createJobQueueWithHandlers(handlers);
}

/** Test-friendly: build a queue from an explicit handler map (in-memory when REDIS_URL is unset). */
export function createJobQueueWithHandlers(handlers: JobHandlers): JobQueue {
  if (config.redisUrl) return new BullMQQueue(handlers);
  return new InMemoryQueue(handlers);
}
