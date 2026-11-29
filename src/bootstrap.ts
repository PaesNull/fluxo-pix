import { z } from 'zod';
import { adminId, config, demoSeller, positive, secretText } from './config.js';
import { digest } from './core.js';
import { atomic, pool } from './repositories/db.js';
import { insertAccount } from './repositories/admin.js';

const token = z.string().regex(/^[A-Za-z0-9_-]{32,160}$/);
try {
  await atomic(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(543189)');
    async function ensureUser(id: string, role: string, raw: string, limit: number) {
      await db.query(
        'INSERT INTO users(id,role,token_hash,daily_limit_cents) VALUES ($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING',
        [id, role, digest(token.parse(raw)), limit],
      );
      const existing = (await db.query('SELECT role FROM users WHERE id=$1', [id])).rows[0];
      if (existing?.role !== role) throw Error('bootstrap_role_conflict');
      await db.query('INSERT INTO wallets(user_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
    }
    await ensureUser(adminId, 'admin', secretText('ADMIN_TOKEN'), 1);
    const seller = z
      .uuid()
      .parse(process.env.SELLER_ID ?? (config.mode === 'sandbox' ? demoSeller : undefined));
    await ensureUser(
      seller,
      'seller',
      secretText('SELLER_TOKEN'),
      positive.parse(secretText('SELLER_DAILY_LIMIT_CENTS')),
    );
    const ref = process.env.INITIAL_RECEIVER_REF;
    if (
      ref &&
      !(await db.query('SELECT 1 FROM accounts_pool WHERE seller_id=$1', [seller])).rowCount
    ) {
      await insertAccount(db, adminId, {
        seller_id: seller,
        key_ref: ref,
        daily_limit_cents: positive.parse(secretText('ACCOUNT_DAILY_LIMIT_CENTS')),
      });
    }
  });
  console.log('bootstrap_ok');
} finally {
  await pool.end();
}
