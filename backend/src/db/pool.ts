import { Pool } from 'pg';
import { config } from '../config';

let pool: Pool | null = null;

/** Returns a pg Pool only when DATABASE_URL is set, otherwise null (in-memory mode). */
export function getPool(): Pool | null {
  if (!config.databaseUrl) return null;
  if (!pool) {
    pool = new Pool({ connectionString: config.databaseUrl, max: 10 });
    pool.on('error', (err) => console.error(JSON.stringify({ level: 'error', message: 'pg pool error', error: String(err) })));
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) { await pool.end(); pool = null; }
}

export function dbMode(): 'postgres' | 'memory' {
  return config.databaseUrl ? 'postgres' : 'memory';
}
