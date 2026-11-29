import { verify } from 'node:crypto';
import ipaddr from 'ipaddr.js';
import { z } from 'zod';
import { config } from '../config.js';
import { Fault } from '../core.js';
import { audit, pool } from '../repositories/db.js';
import { synchronize } from './payments.js';
export const txidSchema = z.string().regex(/^[a-zA-Z0-9]{26,35}$/);
export function allowed(peer: string | undefined) {
  if (!peer || !ipaddr.isValid(peer)) return false;
  const address = ipaddr.process(peer);
  return config.networks.some(
    ([network, bits]) => network.kind() === address.kind() && address.match(network, bits),
  );
}
export function signature(raw: Buffer, time: string, encoded: string) {
  return (
    /^\d{10}$/.test(time) &&
    Math.abs(Date.now() / 1000 - Number(time)) <= 300 &&
    /^[A-Za-z0-9+/]{86}==$/.test(encoded) &&
    verify(
      null,
      Buffer.concat([Buffer.from(time + '.'), raw]),
      config.verifyKey,
      Buffer.from(encoded, 'base64'),
    )
  );
}
export async function receive(raw: Buffer, time: string, sig: string) {
  if (!signature(raw, time, sig)) {
    await audit(pool, 'invalid_webhook_signature', true);
    throw new Fault(401, 'invalid_webhook_signature');
  }
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Fault(400, 'invalid_json');
  }
  const { pix } = z
    .object({
      pix: z
        .array(z.object({ txid: txidSchema }))
        .min(1)
        .max(100),
    })
    .parse(body);
  for (const txid of new Set(pix.map((x) => x.txid))) {
    try {
      await synchronize(txid);
    } catch (e) {
      if (!(e instanceof Fault && e.status === 404)) throw e;
      await audit(pool, 'unmatched_webhook', true, null, null, { txid });
    }
  }
}
