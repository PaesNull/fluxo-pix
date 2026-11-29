import { z } from 'zod';
import { createPublicKey } from 'node:crypto';
import ipaddr from 'ipaddr.js';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw Error('Configuração ausente: ' + name);
  return value;
}
export function key32(name: string) {
  const bytes = Buffer.from(required(name), 'base64');
  if (bytes.length !== 32) throw Error('Chave inválida: ' + name);
  return bytes;
}
const mode = z.enum(['sandbox', 'bank']).parse(required('PIX_MODE'));
export const adminId = '00000000-0000-4000-8000-000000000001';
export const demoSeller = '00000000-0000-4000-8000-000000000002';
export const positive = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const refName = z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/);
const verifyKey = createPublicKey(Buffer.from(required('WEBHOOK_PUBLIC_KEY_B64'), 'base64'));
if (verifyKey.asymmetricKeyType !== 'ed25519') throw Error('Webhook exige Ed25519');
export const config = {
  mode,
  port: z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(process.env.PORT ?? 3000),
  db: required('DATABASE_URL'),
  redis: required('REDIS_URL'),
  encryption: key32('DATA_KEY_B64'),
  fingerprint: key32('INDEX_KEY_B64'),
  verifyKey,
  networks: required('WEBHOOK_CIDRS')
    .split(',')
    .map((x) => ipaddr.parseCIDR(x.trim())),
  anomaly: positive.parse(process.env.ALERT_CENTS ?? 1000000),
  poolSize: positive.parse(process.env.PG_POOL_SIZE ?? 12),
};
export function secretText(name: string) {
  return required(name);
}
