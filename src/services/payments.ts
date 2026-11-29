import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { Fault, unseal, type Payment } from '../core.js';
import { redis } from '../repositories/db.js';
import * as repo from '../repositories/payments.js';
import { snapshot } from '../providers/gateway.js';
const unlock =
  "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";

export async function synchronize(txid: string) {
  const key = 'pix:charge:' + txid,
    owner = randomUUID();
  if (!redis.isReady) throw new Fault(503, 'lock_unavailable');
  if (!(await redis.set(key, owner, { NX: true, PX: 60000 }))) throw new Fault(503, 'charge_busy');
  try {
    const p = await repo.byTxid(txid);
    if (!p) throw new Fault(404, 'payment_not_found');
    if (p.status === 'paid' || p.status === 'review') return p;
    const { decision, qr } = await snapshot(p);
    if (qr && !p.qr_cipher && decision.state === 'pending') await repo.saveQR(p, qr);
    await repo.applyDecision(p, decision);
    return (await repo.byTxid(txid))!;
  } finally {
    await redis.eval(unlock, { keys: [key], arguments: [owner] }).catch(() => {});
  }
}
export async function present(p: Payment) {
  const qr = p.qr_cipher && p.status === 'pending' ? unseal(p.qr_cipher, p.txid) : null;
  return {
    external_id: p.external_id,
    txid: p.txid,
    status: p.status,
    amount_cents: p.amount_cents,
    fee_cents: p.fee_cents,
    net_cents: p.amount_cents - p.fee_cents,
    paid_at: p.paid_at,
    end_to_end_id: p.end_to_end_id,
    pix_copy_paste: qr,
    qr_png_data_url: qr ? await QRCode.toDataURL(qr) : null,
  };
}
// Explicit merchant projection so new internal fields stay private by default.
export function merchantPayment(p: Awaited<ReturnType<typeof present>>) {
  return {
    external_id: p.external_id,
    txid: p.txid,
    status: p.status,
    amount_cents: p.amount_cents,
    net_cents: p.net_cents,
    paid_at: p.paid_at,
    end_to_end_id: p.end_to_end_id,
    pix_copy_paste: p.pix_copy_paste,
    qr_png_data_url: p.qr_png_data_url,
  };
}
export async function create(seller: string, external: string, amount: number) {
  const reservation = await repo.reserve(seller, external, amount);
  let p = (await repo.byTxid(reservation.txid))!;
  if (p.status === 'creating') {
    try {
      p = await synchronize(p.txid);
    } catch (error) {
      // A reserva persistida permite recuperar inclusive timeouts após aceite do PUT.
      console.error('charge_sync_deferred', p.txid);
      p = (await repo.byTxid(p.txid))!;
      if (error instanceof Fault && error.status === 404) throw error;
    }
  }
  return {
    status: p.status === 'creating' ? 202 : reservation.fresh ? 201 : 200,
    body: await present(p),
  };
}
export async function readPayment(seller: string, external: string) {
  const p = await repo.byExternal(seller, external);
  if (!p) throw new Fault(404, 'payment_not_found');
  return present(p);
}
export async function reconcile(cutoff = new Date()) {
  let count = 0;
  for (;;) {
    const jobs = await repo.due(cutoff);
    if (!jobs.length) return count;
    await Promise.all(
      jobs.map(async ({ txid }) => {
        try {
          await synchronize(txid);
        } catch {
          console.error('reconcile_deferred', txid);
        }
      }),
    );
    count += jobs.length;
  }
}
