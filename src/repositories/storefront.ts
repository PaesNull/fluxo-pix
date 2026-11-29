import { pool } from './db.js';
import { dailySeries } from './dashboard.js';

export async function storefrontOverview(seller: string, days: number) {
  const [summary, series] = await Promise.all([
    pool.query(
      `SELECT
    count(*) AS count, count(*) FILTER(WHERE status='paid') AS paid,
    count(*) FILTER(WHERE status IN ('creating','pending')) AS pending,
    COALESCE(sum(amount_cents) FILTER(WHERE status IN ('creating','pending')),0) AS awaiting,
    COALESCE(sum(amount_cents) FILTER(WHERE status='paid'),0) AS volume,
    (SELECT balance_cents FROM wallet_balances WHERE user_id=$1) AS net
    FROM transactions WHERE seller_id=$1`,
      [seller],
    ),
    dailySeries(seller, days),
  ]);
  return { totals: summary.rows[0], series: series.rows };
}

export type Filters = { q: string; status: string; from?: string; to?: string };
export async function merchantHistory(
  seller: string,
  filters: Filters,
  limit: number,
  offset: number,
) {
  return (
    await pool.query(
      `SELECT external_id,txid,status,amount_cents,created_at,paid_at
    FROM transactions WHERE seller_id=$1
    AND ($2='' OR strpos(lower(external_id),lower($2))>0)
    AND ($3='' OR status=$3 OR ($3='open' AND status IN ('creating','pending')))
    AND ($4::date IS NULL OR created_at >= ($4::date::timestamp AT TIME ZONE 'America/Sao_Paulo'))
    AND ($5::date IS NULL OR created_at < (($5::date+1)::timestamp AT TIME ZONE 'America/Sao_Paulo'))
    ORDER BY created_at DESC,id DESC LIMIT $6 OFFSET $7`,
      [seller, filters.q, filters.status, filters.from ?? null, filters.to ?? null, limit, offset],
    )
  ).rows;
}
export async function merchantLedger(seller: string, page: number) {
  const rows = (
    await pool.query(
      `SELECT t.external_id,t.paid_at,e.amount_cents
    FROM wallet_entries e JOIN wallets w ON w.id=e.wallet_id JOIN transactions t ON t.id=e.transaction_id
    WHERE w.user_id=$1 AND t.seller_id=$1 AND e.kind='seller_net'
    ORDER BY t.paid_at DESC,t.id DESC LIMIT 21 OFFSET $2`,
      [seller, page * 20],
    )
  ).rows;
  return { items: rows.slice(0, 20), more: rows.length > 20 };
}
