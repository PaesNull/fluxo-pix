import { setTimeout as delay } from 'node:timers/promises';
import { pool, redis } from './repositories/db.js';
import { reconcile } from './services/payments.js';
await redis.connect();
const stop = new AbortController();
process.on('SIGTERM', () => stop.abort());
process.on('SIGINT', () => stop.abort());
try {
  while (!stop.signal.aborted) {
    // Janelas fixas no relógio. Réplicas compartilham o lote com SKIP LOCKED.
    const slot = Math.floor(Date.now() / 300000) * 300000;
    try {
      console.log('reconciliation_checked', await reconcile(new Date(slot)));
    } catch {
      console.error('reconciliation_unavailable');
    }
    await delay(Math.max(100, slot + 300000 - Date.now()), undefined, {
      signal: stop.signal,
    }).catch(() => {});
  }
} finally {
  await Promise.allSettled([pool.end(), redis.close()]);
}
