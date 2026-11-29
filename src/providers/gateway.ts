import { Agent, request } from 'undici';
import { z } from 'zod';
import { config, refName, secretText } from '../config.js';
import { brl, Fault, unseal, type Payment } from '../core.js';
import type { Decision } from '../repositories/payments.js';
import { pool } from '../repositories/db.js';

const chargeSchema = z.object({
  txid: z.string(),
  chave: z.string(),
  valor: z.object({ original: z.string() }),
  status: z.string(),
  pixCopiaECola: z.string().min(1).max(4096).optional(),
  pix: z
    .array(
      z.object({
        endToEndId: z.string(),
        txid: z.string(),
        valor: z.string(),
        horario: z.string(),
        devolucoes: z.array(z.unknown()).optional(),
      }),
    )
    .optional(),
});
type Charge = z.infer<typeof chargeSchema>;
export function interpret(charge: Charge, p: Payment, pixKey: string): Decision {
  if (
    charge.txid !== p.txid ||
    charge.chave !== pixKey ||
    charge.valor.original !== brl(p.amount_cents)
  )
    return { state: 'review', reason: 'charge_identity_or_value' };
  const receipts = charge.pix ?? [];
  if (receipts.length || charge.status === 'CONCLUIDA') {
    const r = receipts[0];
    if (
      charge.status !== 'CONCLUIDA' ||
      receipts.length !== 1 ||
      !r ||
      r.txid !== p.txid ||
      r.valor !== brl(p.amount_cents) ||
      !/^E[0-9A-Za-z]{31}$/.test(r.endToEndId) ||
      !Number.isFinite(Date.parse(r.horario)) ||
      r.devolucoes?.length
    )
      return { state: 'review', reason: 'receipt_mismatch_or_refund' };
    return { state: 'paid', receipt: { e2e: r.endToEndId, at: r.horario } };
  }
  if (['REMOVIDA_PELO_USUARIO_RECEBEDOR', 'REMOVIDA_PELO_PSP'].includes(charge.status))
    return { state: 'closed' };
  if (charge.status !== 'ATIVA') return { state: 'review', reason: 'unknown_charge_status' };
  return { state: 'pending' };
}
export type Snapshot = { decision: Decision; qr?: string };
function httpsUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search)
    throw Error('invalid_psp_url');
  return url.toString().replace(/\/$/, '');
}
class Bank {
  private readonly dispatcher: Agent;
  private readonly api: string;
  private readonly oauth: string;
  private readonly basic: string;
  private token?: { value: string; until: number };
  private refreshing?: Promise<string>;
  constructor(profile: string) {
    const read = (key: string) => secretText('PSP_' + refName.parse(profile) + '_' + key);
    this.api = httpsUrl(read('API_URL'));
    this.oauth = httpsUrl(read('TOKEN_URL'));
    this.basic = Buffer.from(read('CLIENT_ID') + ':' + read('CLIENT_SECRET')).toString('base64');
    const ca = process.env['PSP_' + profile + '_CA_B64'];
    this.dispatcher = new Agent({
      connections: 8,
      connect: {
        ca: ca ? Buffer.from(ca, 'base64') : undefined,
        cert: Buffer.from(read('CERT_B64'), 'base64'),
        key: Buffer.from(read('KEY_B64'), 'base64'),
        timeout: 5000,
        minVersion: 'TLSv1.2',
      },
    });
  }
  private async fetchToken() {
    const response = await request(this.oauth, {
      method: 'POST',
      dispatcher: this.dispatcher,
      signal: AbortSignal.timeout(8000),
      headers: {
        authorization: 'Basic ' + this.basic,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials&scope=cob.read%20cob.write',
    });
    if (response.statusCode !== 200) {
      await response.body.dump();
      throw new Fault(503, 'psp_auth_unavailable');
    }
    const auth = z
      .object({ access_token: z.string().min(1), expires_in: z.coerce.number().positive() })
      .safeParse(await response.body.json());
    if (!auth.success) throw new Fault(503, 'invalid_psp_token_response');
    const result = auth.data;
    this.token = {
      value: result.access_token,
      until: Date.now() + Math.max(0, result.expires_in - 30) * 1000,
    };
    return result.access_token;
  }
  private accessToken() {
    if (this.token && this.token.until > Date.now()) return Promise.resolve(this.token.value);
    return (this.refreshing ??= this.fetchToken().finally(() => {
      this.refreshing = undefined;
    }));
  }
  private async cob(p: Payment, method: 'GET' | 'PUT', key: string): Promise<Charge | undefined> {
    const response = await request(this.api + '/cob/' + p.txid, {
      method,
      dispatcher: this.dispatcher,
      signal: AbortSignal.timeout(10000),
      headers: {
        authorization: 'Bearer ' + (await this.accessToken()),
        'content-type': 'application/json',
      },
      body:
        method === 'PUT'
          ? JSON.stringify({
              calendario: { expiracao: 3600 },
              chave: key,
              valor: { original: brl(p.amount_cents) },
            })
          : undefined,
    });
    if (method === 'GET' && response.statusCode === 404) {
      await response.body.dump();
      return undefined;
    }
    if (![200, 201].includes(response.statusCode)) {
      if (response.statusCode === 401) this.token = undefined;
      await response.body.dump();
      throw new Fault(503, 'psp_unavailable');
    }
    const result = chargeSchema.safeParse(await response.body.json());
    if (!result.success) throw new Fault(503, 'invalid_psp_charge_response');
    return result.data;
  }
  async snapshot(p: Payment): Promise<Snapshot> {
    const key = unseal(p.key_cipher, p.account_id);
    let c = await this.cob(p, 'GET', key);
    if (!c && p.status === 'creating') c = await this.cob(p, 'PUT', key);
    if (!c) throw new Fault(503, 'psp_charge_unavailable');
    const decision = interpret(c, p, key);
    if (decision.state === 'pending' && !c.pixCopiaECola && !p.qr_cipher)
      throw new Fault(503, 'psp_qr_unavailable');
    return { decision, qr: decision.state === 'pending' ? c.pixCopiaECola : undefined };
  }
}
const banks = new Map<string, Bank>();
export async function snapshot(p: Payment): Promise<Snapshot> {
  if (config.mode === 'bank') {
    let bank = banks.get(p.profile);
    if (!bank) {
      bank = new Bank(p.profile);
      banks.set(p.profile, bank);
    }
    return bank.snapshot(p);
  }
  await pool.query(
    'INSERT INTO sandbox_charges(txid,amount_cents) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    [p.txid, p.amount_cents],
  );
  const row = (await pool.query('SELECT * FROM sandbox_charges WHERE txid=$1', [p.txid])).rows[0];
  const key = unseal(p.key_cipher, p.account_id);
  const charge: Charge = {
    txid: p.txid,
    chave: key,
    valor: { original: brl(p.amount_cents) },
    status: row.paid_at ? 'CONCLUIDA' : 'ATIVA',
    pix: row.paid_at
      ? [
          {
            endToEndId: row.end_to_end_id,
            txid: p.txid,
            valor: brl(row.amount_cents),
            horario: row.paid_at.toISOString(),
          },
        ]
      : [],
  };
  return { decision: interpret(charge, p, key), qr: 'pix-sandbox://cob/' + p.txid };
}
