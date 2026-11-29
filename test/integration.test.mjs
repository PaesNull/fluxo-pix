import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { demoEnv } from './env.mjs';

test(
  'API, webhook, conciliação e ledger em PostgreSQL/Redis',
  {
    skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_REDIS_URL,
    timeout: 120000,
  },
  async (t) => {
    const pair = demoEnv();
    const schema = 'pix_test_' + randomUUID().replaceAll('-', '');
    const root = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await root.connect();
    await root.query('CREATE SCHEMA ' + schema);
    const url = new URL(process.env.TEST_DATABASE_URL);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.toString();
    const { pool, redis } = await import('../dist/repositories/db.js');
    const { makeApp } = await import('../dist/controllers/app.js');
    const { reconcile } = await import('../dist/services/payments.js');
    const { applyDecision, byTxid } = await import('../dist/repositories/payments.js');
    let server;
    t.after(async () => {
      if (server) await new Promise((r) => server.close(r));
      if (redis.isOpen) await redis.close();
      await pool.end();
      await root.query('DROP SCHEMA ' + schema + ' CASCADE');
      await root.end();
    });
    await pool.query(await readFile(new URL('../sql/001_gateway.sql', import.meta.url), 'utf8'));
    execFileSync(process.execPath, ['dist/bootstrap.js'], { env: process.env });
    await redis.connect();
    server = makeApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    const seller = process.env.SELLER_TOKEN,
      admin = process.env.ADMIN_TOKEN;
    async function call(path, token, body, method = body ? 'POST' : 'GET') {
      const r = await fetch(base + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { code: r.status, body: await r.json() };
    }
    const create = (id, amount) =>
      call('/create-payment', seller, { external_id: id, amount_cents: amount });
    async function hook(txid, bad = false) {
      const b = JSON.stringify({ pix: [{ txid, valor: '99999.99' }] });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = sign(null, Buffer.from(ts + '.' + b), pair.privateKey).toString('base64');
      return (
        await fetch(base + '/webhook', {
          method: 'POST',
          body: b,
          headers: {
            'content-type': 'application/json',
            'x-pix-signature': bad ? 'invalid' : sig,
            'x-pix-timestamp': ts,
          },
        })
      ).status;
    }
    const first = await create('order_1', 10000);
    assert.equal(first.code, 201);
    assert.equal(first.body.net_cents, 9950);
    assert.equal(first.body.fee_cents, undefined);
    assert.match(first.body.qr_png_data_url, /^data:image\/png;base64,/);
    const txid = first.body.txid;
    await t.test('reserva concorrente e conflito de parâmetros', async () => {
      const again = await Promise.all(Array.from({ length: 8 }, () => create('order_1', 10000)));
      assert(again.every((x) => x.body.txid === txid));
      assert.equal((await create('order_1', 9000)).code, 409);
      assert.equal(
        (await pool.query('SELECT allocated_cents FROM seller_days')).rows[0].allocated_cents,
        '10000',
      );
    });
    await t.test('webhook inválido e aviso assinado sem liquidação', async () => {
      assert.equal(await hook(txid, true), 401);
      assert.equal(await hook(txid), 204);
      assert.equal((await call('/payments/order_1', seller)).body.status, 'pending');
      assert.equal((await call('/admin/profit', seller)).code, 403);
    });
    await t.test('taxa congelada e split único com chamadas simultâneas', async () => {
      assert.equal((await call('/admin/fees/standard', admin, { fee_cents: 75 }, 'PUT')).code, 200);
      assert.equal((await call('/sandbox/receipts/' + txid, admin, {}, 'POST')).code, 200);
      await Promise.all([reconcile(), ...Array.from({ length: 8 }, () => hook(txid))]);
      assert.equal(await hook(txid), 204);
      assert.equal((await call('/payments/order_1', seller)).body.status, 'paid');
      assert.deepEqual((await call('/admin/profit', admin)).body, {
        gross_fee_revenue_cents: '50',
        paid_count: '1',
      });
      const rows = (
        await pool.query('SELECT balance_cents FROM wallet_balances ORDER BY balance_cents')
      ).rows;
      assert.deepEqual(
        rows.map((r) => r.balance_cents),
        ['50', '9950'],
      );
    });
    await t.test('webhook perdido, falha entre créditos e retomada pelo worker', async () => {
      const p = await create('order_2', 7000);
      assert.equal(p.body.net_cents, 6925);
      await call('/sandbox/receipts/' + p.body.txid, admin, {}, 'POST');
      await pool.query(
        "ALTER TABLE wallet_entries ADD CONSTRAINT inject_failure CHECK(kind <> 'admin_fee' OR amount_cents <> 75)",
      );
      assert.equal(await hook(p.body.txid), 503);
      assert.equal((await pool.query('SELECT count(*) AS n FROM wallet_entries')).rows[0].n, '2');
      assert.equal((await call('/payments/order_2', seller)).body.status, 'pending');
      await pool.query('ALTER TABLE wallet_entries DROP CONSTRAINT inject_failure');
      await reconcile(new Date(Date.now() + 1000));
      assert.equal((await call('/payments/order_2', seller)).body.status, 'paid');
      assert.equal((await call('/admin/profit', admin)).body.gross_fee_revenue_cents, '125');
    });
    await t.test('concorrência no teto e recibo reapresentado em outra cobrança', async () => {
      const a = await Promise.all([create('order_3', 2000), create('order_4', 2000)]);
      assert.deepEqual(a.map((x) => x.code).sort(), [201, 409]);
      const candidate = a.find((x) => x.code === 201);
      const other = await byTxid(candidate.body.txid);
      const paid = await byTxid(txid);
      await applyDecision(other, {
        state: 'paid',
        receipt: { e2e: paid.end_to_end_id, at: paid.paid_at.toISOString() },
      });
      assert.equal((await byTxid(other.txid)).status, 'review');
      assert.equal((await call('/admin/profit', admin)).body.paid_count, '2');
      const logs = (await call('/admin/suspicious', admin)).body.items;
      for (const e of [
        'large_amount',
        'capacity_denied',
        'invalid_webhook_signature',
        'payment_review',
      ])
        assert(logs.some((row) => row.event === e));
    });
    await t.test('desativação preserva o histórico e a cota por vendedor', async () => {
      const account = (await call('/admin/accounts', admin)).body.items[0];
      assert(!('key_cipher' in account));
      assert.equal(
        (await call('/admin/accounts/' + account.id, admin, undefined, 'DELETE')).code,
        200,
      );
      assert.equal((await create('order_5', 100)).body.error, 'receiver_unavailable');
      process.env.RECEIVER_NEXT_SELLER_ID = process.env.SELLER_ID;
      process.env.RECEIVER_NEXT_PROFILE = 'DEMO';
      process.env.RECEIVER_NEXT_PIX_KEY = 'next@example.invalid';
      assert.equal(
        (
          await call('/admin/accounts', admin, {
            seller_id: process.env.SELLER_ID,
            key_ref: 'NEXT',
            daily_limit_cents: 20000,
          })
        ).code,
        201,
      );
      assert.equal((await create('order_6', 2500)).body.error, 'daily_capacity_exceeded');
    });
    await t.test(
      'painel exige administrador e origem válida, grava a tarifa e exibe os créditos',
      async () => {
        const headers = {
          'x-pix-panel': '1',
          'content-type': 'application/json',
          authorization: 'Bearer ' + admin,
        };
        const panel = (path, method = 'GET', body) =>
          fetch(base + '/panel/' + path, {
            headers,
            method,
            body: body ? JSON.stringify(body) : undefined,
          });
        assert.equal(
          (await fetch(base + '/panel/overview', { headers: { 'x-pix-panel': '1' } })).status,
          401,
        );
        assert.equal(
          (
            await fetch(base + '/panel/overview', {
              headers: { ...headers, origin: 'https://example.invalid' },
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await fetch(base + '/panel/overview', {
              headers: { ...headers, authorization: 'Bearer ' + seller },
            })
          ).status,
          403,
        );
        assert.equal((await panel('fees/premium', 'PUT', { fee_cents: 35 })).status, 200);
        assert.equal((await panel('tier', 'PUT', { tier: 'premium' })).status, 200);
        const accounts = (await (await panel('accounts')).json()).items;
        const active = accounts.find((x) => x.active);
        assert.equal((await panel('accounts/' + active.id, 'DELETE')).status, 200);
        assert.equal((await panel('accounts/' + active.id + '/activate', 'POST')).status, 200);
        const order = await panel('payments', 'POST', {
          external_id: 'painel-teste',
          amount_cents: 900,
        });
        assert.equal(order.status, 201);
        assert.equal((await order.json()).fee_cents, 35);
        process.env.DEMO_SIGNING_KEY_B64 = Buffer.from(
          pair.privateKey.export({ format: 'pem', type: 'pkcs8' }),
        ).toString('base64');
        for (let i = 0; i < 2; i++) {
          const paid = await panel('payments/painel-teste/simulate', 'POST');
          assert.equal((await paid.json()).status, 'paid');
        }
        const stats = await (await panel('overview?days=30')).json();
        assert.equal(stats.series.length, 30);
        assert.equal(stats.totals.volume, '17900');
        assert.equal(stats.totals.fees, '160');
        const entries = (await (await panel('ledger')).json()).items.filter(
          (x) => x.external_id === 'painel-teste',
        );
        assert.deepEqual(
          entries.map((x) => x.amount_cents).sort((a, b) => a - b),
          [35, 865],
        );
        assert.equal((await (await panel('payments?q=painel&status=paid')).json()).items.length, 1);
        assert((await (await panel('alerts')).json()).items.length > 0);
      },
    );
    await t.test(
      'vendedor isolado em loopback, histórico, exportação e acesso administrativo',
      async () => {
        const local = makeApp({ localDemoPanel: true }).listen(0, '127.0.0.1');
        await new Promise((resolve) => local.once('listening', resolve));
        const url = 'http://127.0.0.1:' + local.address().port;
        const req = (path, auth, opts = {}) =>
          fetch(url + path, {
            ...opts,
            headers: {
              'x-pix-panel': '1',
              ...(auth ? { authorization: 'Bearer ' + auth } : {}),
              ...opts.headers,
            },
          });
        try {
          for (const path of ['overview', 'ledger', 'accounts', 'alerts', 'audit', 'payments']) {
            assert.equal((await req('/panel/' + path)).status, 401);
            assert.equal((await req('/panel/' + path, seller)).status, 403);
          }
          assert.equal((await req('/panel/fees/standard', seller, { method: 'PUT' })).status, 403);
          assert.equal((await req('/loja/overview', admin)).status, 403);
          assert.equal((await req('/loja/overview', 'invalid')).status, 401);
          const summary = await (await req('/loja/overview')).json();
          assert.equal(summary.totals.net, '17740');
          assert.equal(summary.totals.fees, undefined);
          assert.equal(summary.tiers, undefined);
          const ledger = await (await req('/loja/ledger', seller)).json();
          assert.equal(ledger.items.length, 3);
          assert.equal(
            ledger.items.some((x) => x.kind),
            false,
          );
          const paid = await (await req('/loja/payments/order_1', seller)).json();
          assert.equal(paid.fee_cents, undefined);
          assert.equal(paid.net_cents, 9950);
          const accounts = await req('/loja/accounts', seller);
          assert.equal(accounts.status, 404);
          const csv = await (await req('/loja/export.csv?q=painel&status=paid', seller)).text();
          assert.match(csv, /painel-teste/);
          assert.doesNotMatch(csv, /order_1|admin_fee|fee_cents/i);
          assert.equal((await req('/loja/payments?from=2026-02-31')).status, 400);
          assert.equal((await req('/loja/payments?from=2026-10-01&to=2026-09-30')).status, 400);
          const old = await (await req('/loja/payments?to=2000-01-01')).json();
          assert.equal(old.items.length, 0);
          const { digest } = await import('../dist/core.js');
          const outsider = randomUUID();
          await pool.query(
            "INSERT INTO users(role,token_hash,daily_limit_cents) VALUES ('seller',$1,1000)",
            [digest(outsider)],
          );
          assert.equal((await req('/loja/payments/order_1', outsider)).status, 404);
          assert.equal(
            (await req('/loja/payments/order_1/simulate', outsider, { method: 'POST' })).status,
            404,
          );
          assert.equal((await (await req('/loja/ledger', outsider)).json()).items.length, 0);
          assert.doesNotMatch(
            await (await req('/loja/export.csv', outsider)).text(),
            /order_1|painel-teste/,
          );
          const open = await req('/loja/payments', seller, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ external_id: '-pendente', amount_cents: 100 }),
          });
          assert.equal(open.status, 201);
          assert.equal((await open.json()).fee_cents, undefined);
          const waiting = await (await req('/loja/payments?status=open', seller)).json();
          assert.equal(waiting.items[0].external_id, '-pendente');
          assert.equal(waiting.items[0].fee_cents, undefined);
          assert.match(
            await (await req('/loja/export.csv?status=open', seller)).text(),
            /"'-pendente"/,
          );
          const audit = await (await req('/panel/audit', admin)).json();
          assert(audit.items.some((x) => x.event === 'seller_tier_set'));
        } finally {
          await new Promise((resolve) => local.close(resolve));
        }
      },
    );
  },
);
