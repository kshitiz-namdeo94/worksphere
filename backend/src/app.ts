import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { config } from './config';
import { dbMode } from './db/pool';
import type { Store } from './db/types';
import { errorHandler } from './errors';
import { apiRateLimiter, authRateLimiter } from './middleware/rateLimit';
import { accessLog, requestId } from './middleware/requestId';
import { authRoutes } from './routes/auth';
import { orgRoutes } from './routes/organizations';
import { projectRoutes } from './routes/projects';

export interface AppOptions {
  /** Override the rate limits (tests use small limits to trigger 429 quickly). */
  authRateLimit?: { max: number; windowMs: number };
  apiRateLimit?: { max: number; windowMs: number };
}

export function createApp(store: Store, options: AppOptions = {}): Express {
  const app = express();
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(requestId);
  app.use(accessLog);

  app.get('/health', (_req, res) => res.json({ success: true, data: { status: 'ok' } }));
  app.get('/ready', (_req, res) => res.json({ success: true, data: { status: 'ready', db: dbMode(), uptimeSec: Math.round(process.uptime()) } }));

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
  app.use('/api/v1', apiLimit, projectRoutes(store));

  app.use((_req, res) => res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  app.use(errorHandler);
  return app;
}

export { config };
