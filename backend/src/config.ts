import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  databaseUrl: process.env.DATABASE_URL ?? '',
  redisUrl: process.env.REDIS_URL ?? '',
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET ?? 'dev-access-secret-change-me',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET ?? 'dev-refresh-secret-change-me',
  serviceApiKey: process.env.SERVICE_API_KEY ?? '',
};

if (config.nodeEnv === 'production' && config.jwtAccessSecret.includes('dev-')) {
  throw new Error('JWT_ACCESS_SECRET must be set in production');
}
