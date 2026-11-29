import { randomUUID } from 'node:crypto';
import { adminId, config } from '../config.js';
import { Fault, type Payment, seal } from '../core.js';
import { atomic, audit, pool, type Client } from './db.js';

const joined =
  'SELECT t.*,a.profile,a.key_cipher FROM transactions t JOIN accounts_pool a ON a.id=t.account_id';
export async function byTxid(txid: string) {
  return (await pool.query<Payment>(joined + ' WHERE t.txid=$1', [txid])).rows[0];
}
export async function byExternal(seller: string, external: string) {
  return (
    await pool.query<Payment>(joined + ' WHERE t.seller_id=$1 AND t.external_id=$2', [
      seller,
      external,
    ])
  ).rows[0];
}
export async function reserve(seller: string, external: string, amount: number) {
  const result = await atomic(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [external]);
    const old = (
      await db.query<Payment>('SELECT * FROM transactions WHERE external_id=$1', [external])
    ).rows[0];
    if (old) {
      if (old.seller_id !== seller || old.amount_cents !== amount)
        throw new Fault(409, 'external_id_conflict');
      return { txid: old.txid, fresh: false };
    }
    const user = (
      await db.query(
        `SELECT u.daily_limit_cents,f.fee_cents FROM users u JOIN fee_tiers f
      ON f.name=u.tier WHERE u.id=$1 AND u.role='seller' FOR UPDATE OF u`,
        [seller],
      )
    ).rows[0];
    if (!user) throw new Fault(403, 'seller_required');
    if (amount <= user.fee_cents) throw new Fault(422, 'amount_must_exceed_fee');
    const account = (
      await db.query(
        'SELECT id,daily_limit_cents FROM accounts_pool WHERE seller_id=$1 AND active FOR UPDATE',
        [seller],
      )
    ).rows[0];
    if (!account) throw new Fault(409, 'receiver_unavailable');
    const { day } = (
      await db.query("SELECT to_char(now() AT TIME ZONE 'America/Sao_Paulo','YYYY-MM-DD') AS day")
    ).rows[0];
    const { seller_used, account_used } = (
      await db.query(
        `SELECT
      COALESCE((SELECT allocated_cents FROM seller_days WHERE seller_id=$1 AND day=$3),0) seller_used,
      COALESCE((SELECT allocated_cents FROM account_days WHERE account_id=$2 AND day=$3),0) account_used`,
        [seller, account.id, day],
      )
    ).rows[0];
    if (
      BigInt(seller_used) + BigInt(amount) > BigInt(user.daily_limit_cents) ||
      BigInt(account_used) + BigInt(amount) > BigInt(account.daily_limit_cents)
    ) {
      await audit(db, 'capacity_denied', true, seller, null, {
        amount_cents: amount,
        account_id: account.id,
      });
      return { error: new Fault(409, 'daily_capacity_exceeded') };
    }
    await db.query(
      `INSERT INTO seller_days VALUES ($1,$2,$3) ON CONFLICT (seller_id,day)
      DO UPDATE SET allocated_cents=seller_days.allocated_cents+EXCLUDED.allocated_cents`,
      [seller, day, amount],
    );
    await db.query(
      `INSERT INTO account_days VALUES ($1,$2,$3) ON CONFLICT (account_id,day)
      DO UPDATE SET allocated_cents=account_days.allocated_cents+EXCLUDED.allocated_cents`,
      [account.id, day, amount],
    );
    const txid = randomUUID().replaceAll('-', '');
    const { id } = (
      await db.query(
        `INSERT INTO transactions(external_id,txid,seller_id,account_id,amount_cents,fee_cents,allocation_day)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [external, txid, seller, account.id, amount, user.fee_cents, day],
      )
    ).rows[0];
    await audit(db, 'charge_reserved', false, seller, id);
    if (amount >= config.anomaly)
      await audit(db, 'large_amount', true, seller, id, { amount_cents: amount });
    return { txid, fresh: true };
  });
  if (result.error) throw result.error;
  return result;
}
export async function saveQR(p: Payment, qr: string) {
  await pool.query(
    `UPDATE transactions SET qr_cipher=COALESCE(qr_cipher,$2),
    status=CASE WHEN status='creating' THEN 'pending' ELSE status END WHERE id=$1`,
    [p.id, seal(qr, p.txid)],
  );
}
export type Receipt = { e2e: string; at: string };
export type Decision =
  | { state: 'pending' }
  | { state: 'closed' }
  | { state: 'review'; reason: string }
  | { state: 'paid'; receipt: Receipt };
async function review(db: Client, p: Payment, reason: string) {
  await db.query("UPDATE transactions SET status='review' WHERE id=$1", [p.id]);
  await audit(db, 'payment_review', true, null, p.id, { reason });
}
export async function applyDecision(p: Payment, decision: Decision) {
  if (decision.state === 'pending') return;
  await atomic(async (db) => {
    const current = (
      await db.query<Payment>('SELECT * FROM transactions WHERE id=$1 FOR UPDATE', [p.id])
    ).rows[0]!;
    if (['paid', 'review'].includes(current.status)) return;
    if (decision.state === 'review') return review(db, p, decision.reason);
    if (decision.state === 'closed') {
      await db.query("UPDATE transactions SET status='closed' WHERE id=$1", [p.id]);
      return;
    }
    const { e2e, at } = decision.receipt;
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))', [e2e]);
    if ((await db.query('SELECT 1 FROM transactions WHERE end_to_end_id=$1', [e2e])).rowCount)
      return review(db, p, 'receipt_already_used');
    const credits = [
      [current.seller_id, 'seller_net', current.amount_cents - current.fee_cents],
      [adminId, 'admin_fee', current.fee_cents],
    ] as const;
    for (const [owner, kind, cents] of credits) {
      const wallet = (await db.query('SELECT id FROM wallets WHERE user_id=$1', [owner])).rows[0];
      if (!wallet) throw Error('wallet_missing');
      const bucket = Number.parseInt(p.id.slice(0, 2), 16) % 64;
      await db.query(
        `INSERT INTO wallet_balance_buckets VALUES ($1,$2,$3) ON CONFLICT(wallet_id,bucket)
        DO UPDATE SET balance_cents=wallet_balance_buckets.balance_cents+EXCLUDED.balance_cents`,
        [wallet.id, bucket, cents],
      );
      await db.query(
        'INSERT INTO wallet_entries(transaction_id,kind,wallet_id,amount_cents) VALUES ($1,$2,$3,$4)',
        [p.id, kind, wallet.id, cents],
      );
    }
    await db.query(
      "UPDATE transactions SET status='paid',end_to_end_id=$2,paid_at=$3 WHERE id=$1",
      [p.id, e2e, at],
    );
    await audit(db, 'split_posted', false, null, p.id, { fee_cents: current.fee_cents });
  });
}
export async function due(cutoff: Date) {
  return (
    await pool.query<{ txid: string }>(
      `WITH jobs AS (
    SELECT id FROM transactions WHERE status IN ('creating','pending') AND next_check_at <= $1
    ORDER BY next_check_at,id LIMIT 16 FOR UPDATE SKIP LOCKED)
    UPDATE transactions t SET next_check_at=$1::timestamptz+interval '5 minutes' FROM jobs
    WHERE t.id=jobs.id RETURNING t.txid`,
      [cutoff],
    )
  ).rows;
}
