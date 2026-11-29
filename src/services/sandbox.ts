import { randomUUID, sign } from 'node:crypto';
import { config, secretText } from '../config.js';
import { Fault } from '../core.js';
import { pool } from '../repositories/db.js';
import { receive } from './webhooks.js';

export async function markReceived(txid: string) {
  if (config.mode !== 'sandbox') throw new Fault(404, 'route_not_found');
  const updated = await pool.query(
    `UPDATE sandbox_charges SET paid_at=COALESCE(paid_at,now()),
    end_to_end_id=COALESCE(end_to_end_id,$2) WHERE txid=$1 RETURNING txid,end_to_end_id`,
    [txid, 'E' + randomUUID().replaceAll('-', '').slice(0, 31)],
  );
  if (!updated.rowCount) throw new Fault(404, 'payment_not_found');
  return updated.rows[0];
}

export async function simulate(txid: string) {
  await markReceived(txid);
  const body = Buffer.from(JSON.stringify({ pix: [{ txid }] }));
  const time = String(Math.floor(Date.now() / 1000));
  const sig = sign(
    null,
    Buffer.concat([Buffer.from(time + '.'), body]),
    Buffer.from(secretText('DEMO_SIGNING_KEY_B64'), 'base64'),
  ).toString('base64');
  await receive(body, time, sig);
}
