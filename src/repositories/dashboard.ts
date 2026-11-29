import { pool } from './db.js';

export async function overview(seller: string, days: number) {
  const [totals, series, tiers, user] = await Promise.all([
    pool.query(
      `SELECT count(*) AS count, count(*) FILTER (WHERE status='paid') AS paid,
      count(*) FILTER (WHERE status IN ('creating','pending')) AS pending,
      COALESCE(sum(amount_cents) FILTER (WHERE status='paid'),0) AS volume,
      COALESCE(sum(amount_cents-fee_cents) FILTER (WHERE status='paid'),0) AS net,
      COALESCE(sum(fee_cents) FILTER (WHERE status='paid'),0) AS fees
      FROM transactions WHERE seller_id=$1`,
      [seller],
    ),
    dailySeries(seller, days),
    pool.query('SELECT name,fee_cents FROM fee_tiers ORDER BY name'),
    pool.query('SELECT id,tier FROM users WHERE id=$1', [seller]),
  ]);
  return { totals: totals.rows[0], series: series.rows, tiers: tiers.rows, seller: user.rows[0] };
}

export async function history(seller: string, search: string, status: string, page: number) {
  const rows = (
    await pool.query(
      `SELECT external_id,txid,status,amount_cents,fee_cents,created_at
    FROM transactions WHERE seller_id=$1 AND ($2='' OR strpos(lower(external_id),lower($2))>0)
    AND ($3='' OR status=$3) ORDER BY created_at DESC,id DESC LIMIT 21 OFFSET $4`,
      [seller, search, status, page * 20],
    )
  ).rows;
  return { items: rows.slice(0, 20), more: rows.length > 20 };
}

export async function ledger(seller: string, page: number) {
  const rows = (
    await pool.query(
      `SELECT t.external_id,t.paid_at,e.kind,e.amount_cents
    FROM wallet_entries e JOIN transactions t ON t.id=e.transaction_id
    WHERE t.seller_id=$1 ORDER BY t.paid_at DESC,t.id DESC,e.kind DESC LIMIT 21 OFFSET $2`,
      [seller, page * 20],
    )
  ).rows;
  return { items: rows.slice(0, 20), more: rows.length > 20 };
}

export function dailySeries(seller: string, days: number) {
  return pool.query(
    `WITH bounds AS (
      SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS today
    ), days AS (
      SELECT today-i AS day FROM bounds, generate_series(0,$2::int-1) AS i
    ), daily AS (
      SELECT (paid_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,sum(amount_cents) AS cents
      FROM transactions,bounds WHERE seller_id=$1 AND status='paid'
      AND paid_at >= ((today-($2::int-1))::timestamp AT TIME ZONE 'America/Sao_Paulo') GROUP BY 1
    ) SELECT to_char(days.day,'YYYY-MM-DD') AS day, COALESCE(daily.cents,0)::text AS cents
      FROM days LEFT JOIN daily USING(day) ORDER BY days.day`,
    [seller, days],
  );
}
