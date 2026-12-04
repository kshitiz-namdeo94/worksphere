import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { config } from './config';
import { dbMode } from './db/pool';
import type { Store } from './db/types';
import { errorHandler } from './errors';
import { accessLog, requestId } from './middleware/requestId';
import { authRoutes } from './routes/auth';
import { orgRoutes } from './routes/organizations';
import { projectRoutes } from './routes/projects';

export function createApp(store: Store): Express {
  const app = express();
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(requestId);
  app.use(accessLog);

  app.get('/health', (_req, res) => res.json({ success: true, data: { status: 'ok' } }));
  app.get('/ready', (_req, res) => res.json({ success: true, data: { status: 'ready', db: dbMode(), uptimeSec: Math.round(process.uptime()) } }));

  app.use('/api/v1/auth', authRoutes(store));
  app.use('/api/v1/organizations', orgRoutes(store));
  app.use('/api/v1', projectRoutes(store));

  app.use((_req, res) => res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  app.use(errorHandler);
  return app;
}

export { config };
