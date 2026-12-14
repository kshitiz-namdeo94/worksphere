import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { config } from './config';
import type { Store } from './db/types';
import { errorHandler } from './errors';
import { apiRateLimiter, authRateLimiter } from './middleware/rateLimit';
import { accessLog, requestId } from './middleware/requestId';
import { authRoutes } from './routes/auth';
import { docsRoutes } from './routes/docs';
import { analyticsRoutes } from './routes/analytics';
import { jobRoutes } from './routes/jobs';
import { orgRoutes } from './routes/organizations';
import { projectRoutes } from './routes/projects';
import { inboundWebhookRoutes, webhookRoutes } from './routes/webhooks';
import { billingRoutes, stripeWebhookHandler } from './routes/billing';
import type { BillingClient } from './integrations/billing';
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
  /** Override how the billing client is built (tests pass a fake; defaults to createBillingClient(), which returns null when STRIPE_SECRET_KEY is unset). */
  billingClientFactory?: () => BillingClient | null;
}

export function createApp(store: Store, options: AppOptions = {}): Express {
  const app = express();
  if (options.realtime) setRealtime(options.realtime);
  app.use(helmet());
  app.use(cors());
  // Webhook raw bodies (Assessment 08, Part B): HMAC verification needs the
  // EXACT raw bytes, so these two paths are parsed with express.raw() BEFORE
  // the global express.json(). body-parser marks the request as parsed
  // (req._body), so the later json middleware skips it and req.body stays a
  // Buffer in the handlers. Mounting order matters — do not move this below
  // express.json().
  app.use('/api/v1/webhooks/incoming', express.raw({ type: '*/*', limit: '1mb' }));
  app.use('/api/v1/webhooks/stripe', express.raw({ type: '*/*', limit: '1mb' }));
  // Inbound webhooks (Part B) — no JWT, HMAC only; mounted here, right after
  // the raw parser, so express.json() never touches the body.
  app.use('/api/v1/webhooks', inboundWebhookRoutes(store));
  app.use(express.json({ limit: '1mb' }));
  app.use(requestId);
  app.use(accessLog);
  // Stripe webhook (Assessment 08, Part C) — no JWT, signature-verified.
  // The raw parser above already ran, so express.json() skipped this body
  // and req.body is still a Buffer here. Mounted as a plain handler, not
  // through billingRoutes (that router is the JWT org billing router).
  app.post('/api/v1/webhooks/stripe', stripeWebhookHandler(store));

  app.get('/health', (_req, res) => res.json({ success: true, data: { status: 'ok' } }));
  app.get('/ready', (_req, res) => res.json({ success: true, data: { status: 'ready', db: store.kind, uptimeSec: Math.round(process.uptime()) } }));

  // API documentation (Assessment 13): Swagger UI at /api-docs, raw spec
  // at /openapi.yaml. Public and unthrottled; a missing spec file is a
  // 503 from the docs router, never a crash.
  app.use(docsRoutes());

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
  app.use('/api/v1/organizations', apiLimit, webhookRoutes(store, jobQueue));
  app.use('/api/v1/organizations', apiLimit, billingRoutes(store, { billingClientFactory: options.billingClientFactory }));
  app.use('/api/v1', apiLimit, projectRoutes(store, jobQueue));

  app.use((_req, res) => res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  app.use(errorHandler);
  return app;
}

export { config };
