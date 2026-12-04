import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { config } from './config';
import type { Store } from './db/types';
import { errorHandler } from './errors';
import { apiRateLimiter, authRateLimiter } from './middleware/rateLimit';
import { accessLog, requestId } from './middleware/requestId';
import { authRoutes } from './routes/auth';
import { analyticsRoutes } from './routes/analytics';
import { jobRoutes } from './routes/jobs';
import { orgRoutes } from './routes/organizations';
import { projectRoutes } from './routes/projects';
import { createAnalyticsClient, type AnalyticsClient } from './services/analytics';
import { setRealtime, type RealtimeEmitter } from './realtime';
import { createJobQueue, type JobQueue } from './jobs/queues';

export interface AppOptions {
  /** Override the rate limits (tests use small limits to trigger 429 quickly). */
  authRateLimit?: { max: number; windowMs: number };
  apiRateLimit?: { max: number; windowMs: number };
  /** Override the analytics client (tests pass a fake); defaults to the real FastAPI client. */
  analyticsClient?: AnalyticsClient;
  /** Override the realtime emitter (tests pass a fake/recording emitter); defaults to NoopRealtime. */
  realtime?: RealtimeEmitter;
  /** Override the job queue (tests pass one with controlled handlers). Defaults to createJobQueue(store): BullMQ when REDIS_URL is set, in-memory otherwise. */
  jobQueue?: JobQueue;
}

export function createApp(store: Store, options: AppOptions = {}): Express {
  const app = express();
  if (options.realtime) setRealtime(options.realtime);
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(requestId);
  app.use(accessLog);

  app.get('/health', (_req, res) => res.json({ success: true, data: { status: 'ok' } }));
  app.get('/ready', (_req, res) => res.json({ success: true, data: { status: 'ready', db: store.kind, uptimeSec: Math.round(process.uptime()) } }));

  // Rate limiting (Step 2): stricter on auth (credential guessing), then
  // API-wide. 429s use the standard { success:false, error:{code:'RATE_LIMITED'} } shape.
  const authLimit = options.authRateLimit
    ? authRateLimiter(options.authRateLimit.max, options.authRateLimit.windowMs)
    : authRateLimiter(config.rateLimitAuthMax, config.rateLimitWindowMs);
  const apiLimit = options.apiRateLimit
    ? apiRateLimiter(options.apiRateLimit.max, options.apiRateLimit.windowMs)
    : apiRateLimiter(config.rateLimitApiMax, config.rateLimitWindowMs);

  app.use('/api/v1/auth', authLimit, authRoutes(store));
  app.use('/api/v1/organizations', apiLimit, orgRoutes(store));
  // Analytics lives under the same /organizations prefix; orgRoutes has no
  // /:orgId/analytics/* route, so requests fall through to this router.
  app.use('/api/v1/organizations', apiLimit, analyticsRoutes(store, options.analyticsClient ?? createAnalyticsClient()));
  // One queue instance for the whole app: the routes below enqueue into it
  // and the jobs admin routes read/retry from the same instance.
  const jobQueue = options.jobQueue ?? createJobQueue(store);
  app.use('/api/v1/organizations', apiLimit, jobRoutes(store, jobQueue));
  app.use('/api/v1', apiLimit, projectRoutes(store, jobQueue));

  app.use((_req, res) => res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  app.use(errorHandler);
  return app;
}

export { config };
