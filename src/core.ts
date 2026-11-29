import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { config } from './config.js';
export class Fault extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
export function seal(value: string, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', config.encryption, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((x) => x.toString('base64')).join('.');
}
export function unseal(value: string, context: string) {
  const [iv, tag, body] = value.split('.').map((x) => Buffer.from(x, 'base64'));
  if (!iv || !tag || !body) throw Error('Envelope inválido');
  const cipher = createDecipheriv('aes-256-gcm', config.encryption, iv);
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(body), cipher.final()]).toString('utf8');
}
export const digest = (s: string) => createHash('sha256').update(s).digest();
export const fingerprint = (s: string) =>
  createHmac('sha256', config.fingerprint).update(s).digest();
export const brl = (cents: number) =>
  Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
export type Payment = {
  id: string;
  txid: string;
  external_id: string;
  seller_id: string;
  account_id: string;
  amount_cents: number;
  fee_cents: number;
  status: 'creating' | 'pending' | 'review' | 'closed' | 'paid';
  qr_cipher: string | null;
  end_to_end_id: string | null;
  paid_at: Date | null;
  profile: string;
  key_cipher: string;
};
