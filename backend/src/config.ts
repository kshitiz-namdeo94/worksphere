import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  databaseUrl: process.env.DATABASE_URL ?? '',
  redisUrl: process.env.REDIS_URL ?? '',
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET ?? 'dev-access-secret-change-me',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET ?? 'dev-refresh-secret-change-me',
  serviceApiKey: process.env.SERVICE_API_KEY ?? '',
  /** Base URL of the FastAPI analytics service (Assessment 06). */
  analyticsUrl: process.env.ANALYTICS_URL ?? 'http://localhost:8000',
  /** Rate limits (requests per 15 minutes, per IP) — see middleware/rateLimit.ts. */
  rateLimitAuthMax: Number(process.env.RATE_LIMIT_AUTH_MAX ?? 20),
  rateLimitApiMax: Number(process.env.RATE_LIMIT_API_MAX ?? 300),
  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 15 * 60 * 1000),
};

if (config.nodeEnv === 'production' && config.jwtAccessSecret.includes('dev-')) {
  throw new Error('JWT_ACCESS_SECRET must be set in production');
}
