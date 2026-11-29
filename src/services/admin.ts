import { z } from 'zod';
import { refName } from '../config.js';
import * as repo from '../repositories/admin.js';

const tier = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
const limit = z.coerce.number().int().min(1).max(100).default(50);
const account = z.strictObject({
  seller_id: z.uuid(),
  key_ref: refName,
  daily_limit_cents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export const add = (actor: string, body: unknown) => repo.addAccount(actor, account.parse(body));
export const disable = (actor: string, id: unknown) =>
  repo.disableAccount(actor, z.uuid().parse(id));
export function listAccounts(query: unknown) {
  const q = z.object({ after: z.uuid().optional(), limit }).parse(query);
  return repo.accounts(q.after ?? '00000000-0000-0000-0000-000000000000', q.limit);
}
export function listSuspicious(query: unknown) {
  const cursor = z
    .string()
    .regex(/^[0-9]{1,19}$/)
    .refine((x) => BigInt(x) <= 9223372036854775807n);
  const q = z.object({ before: cursor.optional(), limit }).parse(query);
  return repo.suspicious(q.before ?? '9223372036854775807', q.limit);
}
export const profit = repo.revenue;
export function fee(actor: string, name: unknown, body: unknown) {
  const { fee_cents } = z
    .strictObject({ fee_cents: z.number().int().min(0).max(99999999) })
    .parse(body);
  return repo.setFee(actor, tier.parse(name), fee_cents);
}
export function assign(actor: string, seller: unknown, body: unknown) {
  return repo.setTier(actor, z.uuid().parse(seller), z.strictObject({ tier }).parse(body).tier);
}
