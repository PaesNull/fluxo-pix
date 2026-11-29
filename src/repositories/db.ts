import pg from 'pg';
import { createClient } from 'redis';
import { config } from '../config.js';
export const pool = new pg.Pool({
  connectionString: config.db,
  max: config.poolSize,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
  idle_in_transaction_session_timeout: 20000,
});
pool.on('error', () => console.error('postgres_connection_error'));
export const redis = createClient({
  url: config.redis,
  disableOfflineQueue: true,
  socket: { connectTimeout: 3000 },
});
redis.on('error', () => console.error('redis_connection_error'));
export type Client = pg.PoolClient;
export async function atomic<T>(work: (db: Client) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}
export async function audit(
  db: Pick<Client, 'query'>,
  event: string,
  suspicious = false,
  actor: string | null = null,
  tx: string | null = null,
  details: Record<string, unknown> = {},
) {
  await db.query(
    'INSERT INTO audit_logs(event,suspicious,actor_id,transaction_id,details) VALUES ($1,$2,$3,$4,$5)',
    [event, suspicious, actor, tx, details],
  );
}
