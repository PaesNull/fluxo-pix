import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { demoEnv } from './env.mjs';
const pair = demoEnv();
const { allowed, signature } = await import('../dist/services/webhooks.js');
const { seal, unseal, brl } = await import('../dist/core.js');
const { interpret } = await import('../dist/providers/gateway.js');
test('assinatura cobre bytes, horário e janela de replay', () => {
  const raw = Buffer.from('{"pix":[]}');
  const time = String(Math.floor(Date.now() / 1000));
  const signed = (t) =>
    sign(null, Buffer.concat([Buffer.from(t + '.'), raw]), pair.privateKey).toString('base64');
  assert.equal(signature(raw, time, signed(time)), true);
  assert.equal(signature(Buffer.from('{"pix": []}'), time, signed(time)), false);
  const stale = String(Number(time) - 301);
  assert.equal(signature(raw, stale, signed(stale)), false);
});
test('allowlist normaliza IPv4 mapeado e recusa origem externa', () => {
  assert.equal(allowed('::ffff:127.0.0.1'), true);
  assert.equal(allowed('::1'), true);
  assert.equal(allowed('10.1.2.3'), false);
  assert.equal(allowed(undefined), false);
});
test('AES-GCM vincula o segredo ao registro', () => {
  const enc = seal('segredo', 'conta');
  assert.equal(unseal(enc, 'conta'), 'segredo');
  assert.throws(() => unseal(enc, 'outra'));
  assert.notEqual(enc, seal('segredo', 'conta'));
  assert.equal(brl(105), '1.05');
});
test('confirmação exige identidade, recibo único, valor exato e ausência de devoluções', () => {
  const p = { txid: 'abc', amount_cents: 2105 };
  const pix = {
    txid: 'abc',
    valor: '21.05',
    horario: new Date().toISOString(),
    endToEndId: 'E' + '1'.repeat(31),
  };
  const c = {
    txid: 'abc',
    chave: 'k',
    valor: { original: '21.05' },
    status: 'CONCLUIDA',
    pix: [pix],
  };
  assert.equal(interpret(c, p, 'k').state, 'paid');
  for (const change of [
    { txid: 'x' },
    { chave: 'x' },
    { pix: [] },
    { pix: [pix, pix] },
    { pix: [{ ...pix, valor: '0.01' }] },
    { pix: [{ ...pix, devolucoes: [{}] }] },
    { pix: [{ ...pix, endToEndId: 'invalid' }] },
  ])
    assert.equal(interpret({ ...c, ...change }, p, 'k').state, 'review');
});
