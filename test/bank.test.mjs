import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:https';
import { demoEnv } from './env.mjs';

const openssl = process.env.OPENSSL_BIN ?? 'openssl';
const available = spawnSync(openssl, ['version'], { windowsHide: true }).status === 0;
test(
  'adaptador bancário com mTLS recupera PUT aceito cuja resposta se perdeu',
  { skip: !available },
  async (t) => {
    demoEnv();
    process.env.PIX_MODE = 'bank';
    const dir = await mkdtemp(join(tmpdir(), 'pix-tls-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const run = (args) =>
      execFileSync(openssl, args, { cwd: dir, stdio: 'ignore', windowsHide: true });
    run([
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=Pix Test CA',
      '-keyout',
      'ca.key',
      '-out',
      'ca.pem',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
    ]);
    for (const name of ['server', 'client']) {
      run([
        'req',
        '-new',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-subj',
        '/CN=' + name,
        '-keyout',
        name + '.key',
        '-out',
        name + '.csr',
        '-addext',
        name === 'server' ? 'subjectAltName=IP:127.0.0.1' : 'extendedKeyUsage=clientAuth',
      ]);
      run([
        'x509',
        '-req',
        '-in',
        name + '.csr',
        '-CA',
        'ca.pem',
        '-CAkey',
        'ca.key',
        '-CAcreateserial',
        '-days',
        '1',
        '-copy_extensions',
        'copy',
        '-out',
        name + '.pem',
      ]);
    }
    const file = (name) => readFile(join(dir, name));
    let creates = 0,
      tokens = 0,
      charge = null,
      paid = false;
    const txid = 'a'.repeat(32),
      pixKey = 'loja@example.invalid';
    const server = createServer(
      {
        ca: await file('ca.pem'),
        cert: await file('server.pem'),
        key: await file('server.key'),
        requestCert: true,
        rejectUnauthorized: true,
      },
      async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (!req.socket.authorized) {
          res.writeHead(403).end();
          return;
        }
        if (
          req.url === '/oauth' &&
          req.headers.authorization === 'Basic ' + Buffer.from('id:test-secret').toString('base64')
        ) {
          tokens++;
          res.end(JSON.stringify({ access_token: 'test-access', expires_in: 60 }));
          return;
        }
        if (req.headers.authorization !== 'Bearer test-access' || req.url !== '/v2/cob/' + txid) {
          res.writeHead(403).end();
          return;
        }
        if (req.method === 'PUT') {
          const parts = [];
          for await (const part of req) parts.push(part);
          const input = JSON.parse(Buffer.concat(parts).toString());
          creates++;
          charge = {
            txid,
            chave: input.chave,
            valor: input.valor,
            status: 'ATIVA',
            pixCopiaECola: 'qr-fixture',
          };
          req.socket.destroy();
          return;
        }
        if (!charge) {
          res.writeHead(404).end('{}');
          return;
        }
        const pix = {
          txid,
          endToEndId: 'E' + '0'.repeat(31),
          valor: '23.45',
          horario: new Date().toISOString(),
        };
        res.end(JSON.stringify(paid ? { ...charge, status: 'CONCLUIDA', pix: [pix] } : charge));
      },
    );
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const base = 'https://127.0.0.1:' + server.address().port;
    Object.assign(process.env, {
      PSP_TEST_API_URL: base + '/v2',
      PSP_TEST_TOKEN_URL: base + '/oauth',
      PSP_TEST_CLIENT_ID: 'id',
      PSP_TEST_CLIENT_SECRET: 'test-secret',
      PSP_TEST_CA_B64: (await file('ca.pem')).toString('base64'),
      PSP_TEST_KEY_B64: (await file('client.key')).toString('base64'),
      PSP_TEST_CERT_B64: (await file('client.pem')).toString('base64'),
    });
    const { seal } = await import('../dist/core.js');
    const { snapshot } = await import('../dist/providers/gateway.js');
    const p = {
      txid,
      account_id: 'acct-test',
      profile: 'TEST',
      status: 'creating',
      amount_cents: 2345,
      key_cipher: seal(pixKey, 'acct-test'),
    };
    await assert.rejects(() => snapshot(p));
    const recovered = await snapshot(p);
    assert.equal(recovered.decision.state, 'pending');
    assert.equal(recovered.qr, 'qr-fixture');
    paid = true;
    assert.equal((await snapshot(p)).decision.state, 'paid');
    assert.equal(creates, 1);
    assert.equal(tokens, 1);
  },
);
