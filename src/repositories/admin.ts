import { randomUUID } from 'node:crypto';
import { config, refName } from '../config.js';
import { Fault, seal, fingerprint } from '../core.js';
import { atomic, pool, audit, type Client } from './db.js';

export type AccountInput = { seller_id: string; key_ref: string; daily_limit_cents: number };
export async function insertAccount(db: Client, actor: string, input: AccountInput) {
  const ref = 'RECEIVER_' + refName.parse(input.key_ref) + '_';
  const key = process.env[ref + 'PIX_KEY'];
  if (!key || key.length > 256 || process.env[ref + 'SELLER_ID'] !== input.seller_id)
    throw new Fault(422, 'receiver_binding_invalid');
  const profile = refName.safeParse(process.env[ref + 'PROFILE']);
  if (
    !profile.success ||
    (config.mode === 'bank' && !process.env['PSP_' + profile.data + '_CLIENT_ID'])
  )
    throw new Fault(422, 'profile_unavailable');
  const seller = await db.query("SELECT id FROM users WHERE id=$1 AND role='seller' FOR UPDATE", [
    input.seller_id,
  ]);
  if (!seller.rowCount) throw new Fault(404, 'seller_not_found');
  const id = randomUUID();
  const account = (
    await db.query(
      `INSERT INTO accounts_pool(id,seller_id,profile,key_cipher,key_fingerprint,daily_limit_cents)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,seller_id,profile,daily_limit_cents,active`,
      [id, input.seller_id, profile.data, seal(key, id), fingerprint(key), input.daily_limit_cents],
    )
  ).rows[0];
  await audit(db, 'receiver_added', false, actor, null, {
    account_id: id,
    seller_id: input.seller_id,
  });
  return account;
}
export const addAccount = (actor: string, input: AccountInput) =>
  atomic((db) => insertAccount(db, actor, input));
export async function reactivateAccount(actor: string, id: string) {
  return atomic(async (db) => {
    const row = (
      await db.query(
        'UPDATE accounts_pool SET active=true WHERE id=$1 AND NOT active RETURNING id,active',
        [id],
      )
    ).rows[0];
    if (!row) {
      if (!(await db.query('SELECT 1 FROM accounts_pool WHERE id=$1', [id])).rowCount)
        throw new Fault(404, 'account_not_found');
      return { id, active: true };
    }
    await audit(db, 'receiver_reactivated', false, actor, null, { account_id: id });
    return row;
  });
}
export async function disableAccount(actor: string, id: string) {
  return atomic(async (db) => {
    const r = await db.query(
      'UPDATE accounts_pool SET active=false WHERE id=$1 AND active RETURNING id,active',
      [id],
    );
    if (!r.rowCount) {
      if (!(await db.query('SELECT 1 FROM accounts_pool WHERE id=$1', [id])).rowCount)
        throw new Fault(404, 'account_not_found');
      return { id, active: false };
    }
    await audit(db, 'receiver_disabled', false, actor, null, { account_id: id });
    return r.rows[0];
  });
}
export async function accounts(after: string, limit: number) {
  return (
    await pool.query(
      `SELECT id,seller_id,profile,daily_limit_cents,active FROM accounts_pool
    WHERE id>$1 ORDER BY id LIMIT $2`,
      [after, limit],
    )
  ).rows;
}
export async function suspicious(before: string, limit: number) {
  return (
    await pool.query(
      `SELECT id,event,actor_id,transaction_id,created_at,details FROM audit_logs
    WHERE suspicious AND id<$1 ORDER BY id DESC LIMIT $2`,
      [before, limit],
    )
  ).rows;
}
export async function revenue() {
  return (
    await pool.query(`SELECT COALESCE(sum(amount_cents),0)::text AS gross_fee_revenue_cents,
    count(*)::text AS paid_count FROM wallet_entries WHERE kind='admin_fee'`)
  ).rows[0];
}
export async function setFee(actor: string, tier: string, fee: number) {
  return atomic(async (db) => {
    await db.query(
      `INSERT INTO fee_tiers(name,fee_cents) VALUES($1,$2)
      ON CONFLICT(name) DO UPDATE SET fee_cents=EXCLUDED.fee_cents`,
      [tier, fee],
    );
    await audit(db, 'tier_fee_set', false, actor, null, { tier, fee_cents: fee });
    return { tier, fee_cents: fee };
  });
}
export async function setTier(actor: string, seller: string, tier: string) {
  return atomic(async (db) => {
    if (!(await db.query('SELECT 1 FROM fee_tiers WHERE name=$1', [tier])).rowCount)
      throw new Fault(404, 'tier_not_found');
    if (
      !(await db.query("UPDATE users SET tier=$2 WHERE id=$1 AND role='seller'", [seller, tier]))
        .rowCount
    )
      throw new Fault(404, 'seller_not_found');
    await audit(db, 'seller_tier_set', false, actor, null, { seller_id: seller, tier });
    return { seller_id: seller, tier };
  });
}
