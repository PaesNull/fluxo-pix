import express from 'express';
import { z } from 'zod';
import { Fault } from '../core.js';
import * as payments from '../services/payments.js';
import { simulate } from '../services/sandbox.js';
import { storefrontOverview, merchantHistory, merchantLedger } from '../repositories/storefront.js';
import { panelAccess } from './panel-access.js';
const page = z.coerce.number().int().min(0).max(1000000).default(0);
const external = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
const filters = z
  .object({
    page,
    q: z.string().max(120).default(''),
    status: z.enum(['', 'open', 'creating', 'pending', 'paid', 'review', 'closed']).default(''),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to);
const labels: Record<string, string> = {
  creating: 'Em criação',
  pending: 'Pendente',
  paid: 'Pago',
  review: 'Em revisão',
  closed: 'Encerrado',
};
const formatDate = (v: Date | null) =>
  v ? v.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '';
function csvCell(v: string) {
  const safe = /^[=+@\-\t\r\n]/.test(v) ? "'" + v : v;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function storefront(localDemo: boolean) {
  const router = express.Router();
  router.use(panelAccess('seller', localDemo));
  router.get('/overview', async (req, res) =>
    res.json(
      await storefrontOverview(
        res.locals.actor,
        Number(z.enum(['7', '30']).default('7').parse(req.query.days)),
      ),
    ),
  );
  router.get('/ledger', async (req, res) =>
    res.json(await merchantLedger(res.locals.actor, page.parse(req.query.page))),
  );
  router.get('/export.csv', async (req, res) => {
    const f = filters.parse(req.query);
    const rows = await merchantHistory(res.locals.actor, f, 10001, 0);
    if (rows.length > 10000) throw new Fault(422, 'narrow_export');
    const lines = [
      ['Pedido', 'Status', 'Valor (BRL)', 'Criação (São Paulo)', 'Confirmação (São Paulo)', 'Txid'],
      ...rows.map((r) => [
        r.external_id,
        labels[r.status] ?? r.status,
        (r.amount_cents / 100).toFixed(2).replace('.', ','),
        formatDate(r.created_at),
        formatDate(r.paid_at),
        r.txid,
      ]),
    ];
    res
      .attachment('cobrancas-pix.csv')
      .type('text/csv')
      .send('\uFEFF' + lines.map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n');
  });
  router.get('/payments', async (req, res) => {
    const f = filters.parse(req.query),
      rows = await merchantHistory(res.locals.actor, f, 21, f.page * 20);
    res.json({ items: rows.slice(0, 20), more: rows.length > 20 });
  });
  router.post('/payments', async (req, res) => {
    const b = z
      .strictObject({
        external_id: external,
        amount_cents: z.number().int().positive().max(99999999),
      })
      .parse(req.body);
    const r = await payments.create(res.locals.actor, b.external_id, b.amount_cents);
    res.status(r.status).json(payments.merchantPayment(r.body));
  });
  router.get('/payments/:id', async (req, res) =>
    res.json(
      payments.merchantPayment(
        await payments.readPayment(res.locals.actor, external.parse(req.params.id)),
      ),
    ),
  );
  router.post('/payments/:id/simulate', async (req, res) => {
    const id = external.parse(req.params.id),
      seller = res.locals.actor;
    const p = await payments.readPayment(seller, id);
    if (p.status === 'pending') await simulate(p.txid);
    else if (p.status !== 'paid') throw new Fault(409, 'charge_not_pending');
    res.json(payments.merchantPayment(await payments.readPayment(seller, id)));
  });
  return router;
}
