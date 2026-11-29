import { Fault } from '../core.js';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { adminId, demoSeller } from '../config.js';
import { panelAccess } from './panel-access.js';
import { storefront } from './storefront.js';
import { pool } from '../repositories/db.js';
import { overview, history, ledger } from '../repositories/dashboard.js';
import * as admin from '../services/admin.js';
import * as payments from '../services/payments.js';
import { simulate } from '../services/sandbox.js';
import { reactivateAccount } from '../repositories/admin.js';

const page = z.coerce.number().int().min(0).max(1000000).default(0);
const external = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
export function panel(localDemo: boolean) {
  const router = express.Router();
  const assets = fileURLToPath(new URL('../../public/', import.meta.url));
  const seller = process.env.SELLER_ID ?? demoSeller;
  router.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  router.get(['/', '/administracao'], (_req, res) => res.sendFile('index.html', { root: assets }));
  router.use('/assets', express.static(assets, { index: false, redirect: false }));
  router.use('/loja', storefront(localDemo));
  router.use('/panel', panelAccess('admin'));
  router.get('/panel/audit', async (req, res) => {
    const before = z
      .string()
      .regex(/^[0-9]{1,19}$/)
      .refine((v) => BigInt(v) <= 9223372036854775807n)
      .optional()
      .parse(req.query.before);
    const rows = (
      await pool.query(
        `SELECT id,event,actor_id,transaction_id,created_at FROM audit_logs
      WHERE ($1::bigint IS NULL OR id<$1) ORDER BY id DESC LIMIT 21`,
        [before ?? null],
      )
    ).rows;
    res.json({ items: rows.slice(0, 20), more: rows.length > 20 });
  });
  router.get('/panel/overview', async (req, res) => {
    const days = z.enum(['7', '30']).default('7').parse(req.query.days);
    res.json(await overview(seller, Number(days)));
  });
  router.get('/panel/payments', async (req, res) => {
    const q = z
      .object({
        q: z.string().max(120).default(''),
        status: z.enum(['', 'creating', 'pending', 'paid', 'review', 'closed']).default(''),
        page,
      })
      .parse(req.query);
    res.json(await history(seller, q.q, q.status, q.page));
  });
  router.post('/panel/payments', async (req, res) => {
    const b = z
      .strictObject({
        external_id: external,
        amount_cents: z.number().int().positive().max(99999999),
      })
      .parse(req.body);
    const result = await payments.create(seller, b.external_id, b.amount_cents);
    res.status(result.status).json(result.body);
  });
  router.get('/panel/payments/:id', async (req, res) =>
    res.json(await payments.readPayment(seller, external.parse(req.params.id))),
  );
  router.post('/panel/payments/:id/simulate', async (req, res) => {
    const id = external.parse(req.params.id);
    const payment = await payments.readPayment(seller, id);
    if (payment.status === 'pending') await simulate(payment.txid);
    else if (payment.status !== 'paid') throw new Fault(409, 'charge_not_pending');
    res.json(await payments.readPayment(seller, id));
  });
  router.get('/panel/ledger', async (req, res) =>
    res.json(await ledger(seller, page.parse(req.query.page))),
  );
  router.get('/panel/accounts', async (req, res) =>
    res.json({ items: await admin.listAccounts(req.query) }),
  );
  router.post('/panel/accounts', async (req, res) =>
    res.status(201).json(await admin.add(adminId, { ...req.body, seller_id: seller })),
  );
  router.delete('/panel/accounts/:id', async (req, res) =>
    res.json(await admin.disable(adminId, req.params.id)),
  );
  router.post('/panel/accounts/:id/activate', async (req, res) =>
    res.json(await reactivateAccount(adminId, z.uuid().parse(req.params.id))),
  );
  router.put('/panel/fees/:tier', async (req, res) =>
    res.json(await admin.fee(adminId, req.params.tier, req.body)),
  );
  router.put('/panel/tier', async (req, res) =>
    res.json(await admin.assign(adminId, seller, req.body)),
  );
  router.get('/panel/alerts', async (req, res) =>
    res.json({ items: await admin.listSuspicious(req.query) }),
  );
  return router;
}
