process.env.JWT_ACCESS_SECRET = 'test-access-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
// Keep a DATABASE_URL set by the environment (the Postgres integration job
// sets one); otherwise default to the in-memory store.
if (!process.env.DATABASE_URL) process.env.DATABASE_URL = '';
