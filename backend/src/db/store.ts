import { MemoryStore } from './memory';
import { getPool } from './pool';
import { PostgresStore } from './postgres';
import type { Store } from './types';

/** Factory: Postgres when DATABASE_URL is set, otherwise the in-memory store (same interface). */
export function getStore(): Store {
  const pool = getPool();
  return pool ? new PostgresStore(pool) : new MemoryStore();
}
