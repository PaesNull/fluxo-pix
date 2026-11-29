import express, { type RequestHandler, type ErrorRequestHandler } from 'express';
import { panel } from './panel.js';
import { markReceived } from '../services/sandbox.js';
import { TLSSocket } from 'node:tls';
import { z } from 'zod';
import { config } from '../config.js';
import { digest, Fault } from '../core.js';
import { pool, redis } from '../repositories/db.js';
import * as payments from '../services/payments.js';
import * as admin from '../services/admin.js';
import { allowed, receive, txidSchema } from '../services/webhooks.js';

function authorize(role: 'admin' | 'seller'): RequestHandler {
  return async (req, res, next) => {
    const token = /^Bearer ([A-Za-z0-9_-]{32,160})$/.exec(req.get('authorization') ?? '')?.[1];
    if (!token) throw new Fault(401, 'unauthorized');
    const user = (
      await pool.query('SELECT id,role FROM users WHERE token_hash=$1', [digest(token)])
    ).rows[0];
    if (!user) throw new Fault(401, 'unauthorized');
    if (user.role !== role) throw new Fault(403, 'forbidden');
    res.locals.actor = user.id;
    next();
  };
}
export function makeApp(options: { localDemoPanel?: boolean } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/ready', async (_req, res) => {
    if (!redis.isReady) throw new Fault(503, 'not_ready');
    await Promise.all([pool.query('SELECT 1 FROM fee_tiers LIMIT 1'), redis.ping()]);
    res.json({ ready: true });
  });
  app.post(
    ['/webhook', '/webhook/pix'],
    (req, _res, next) => {
      if (!allowed(req.socket.remoteAddress)) throw new Fault(403, 'untrusted_peer');
      if (config.mode === 'bank' && (!(req.socket instanceof TLSSocket) || !req.socket.authorized))
        throw new Fault(403, 'client_certificate_required');
      next();
    },
    express.raw({ type: 'application/json', limit: '64kb', inflate: false }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body)) throw new Fault(415, 'json_required');
      await receive(req.body, req.get('x-pix-timestamp') ?? '', req.get('x-pix-signature') ?? '');
      res.status(204).end();
    },
  );
  app.use(express.json({ limit: '32kb' }));
  if (config.mode === 'sandbox') app.use(panel(options.localDemoPanel === true));
  const external = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
  app.post('/create-payment', authorize('seller'), async (req, res) => {
    const b = z
      .strictObject({
        external_id: external,
        amount_cents: z.number().int().positive().max(99999999),
      })
      .parse(req.body);
    const r = await payments.create(res.locals.actor, b.external_id, b.amount_cents);
    res.status(r.status).json(payments.merchantPayment(r.body));
  });
  app.get('/payments/:external', authorize('seller'), async (req, res) =>
    res.json(
      payments.merchantPayment(
        await payments.readPayment(res.locals.actor, external.parse(req.params.external)),
      ),
    ),
  );
  app.use('/admin', authorize('admin'));
  app.get('/admin/profit', async (_req, res) => res.json(await admin.profit()));
  app.get('/admin/accounts', async (req, res) =>
    res.json({ items: await admin.listAccounts(req.query) }),
  );
  app.post('/admin/accounts', async (req, res) =>
    res.status(201).json(await admin.add(res.locals.actor, req.body)),
  );
  app.delete('/admin/accounts/:id', async (req, res) =>
    res.json(await admin.disable(res.locals.actor, req.params.id)),
  );
  app.get('/admin/suspicious', async (req, res) =>
    res.json({ items: await admin.listSuspicious(req.query) }),
  );
  app.put('/admin/fees/:tier', async (req, res) =>
    res.json(await admin.fee(res.locals.actor, req.params.tier, req.body)),
  );
  app.put('/admin/users/:id/tier', async (req, res) =>
    res.json(await admin.assign(res.locals.actor, req.params.id, req.body)),
  );
  if (config.mode === 'sandbox')
    app.post('/sandbox/receipts/:txid', authorize('admin'), async (req, res) => {
      const txid = txidSchema.parse(req.params.txid);
      res.json(await markReceived(txid));
    });
  app.use((_req, _res, next) => next(new Fault(404, 'route_not_found')));
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof Fault) {
      res.status(err.status).json({ error: err.code });
      return;
    }
    if (err instanceof z.ZodError || err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    if (err.type === 'entity.too.large') {
      res.status(413).json({ error: 'payload_too_large' });
      return;
    }
    if (err.type === 'encoding.unsupported') {
      res.status(415).json({ error: 'encoding_unsupported' });
      return;
    }
    if (err.code === '23505') {
      res.status(409).json({ error: 'resource_conflict' });
      return;
    }
    console.error('request_failed', err.name ?? 'Error');
    res.status(503).json({ error: 'service_unavailable' });
  };
  app.use(errors);
  return app;
}
