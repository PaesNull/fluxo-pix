import { sign } from 'node:crypto';
if (process.env.PIX_MODE !== 'sandbox') throw Error('Este script exige PIX_MODE=sandbox');
const [txid, flag] = process.argv.slice(2);
if (!/^[a-zA-Z0-9]{26,35}$/.test(txid ?? '')) throw Error('Informe o txid retornado na cobrança');
const base = 'http://127.0.0.1:' + (process.env.PORT ?? 3000);
const receipt = await fetch(base + '/sandbox/receipts/' + txid, {
  method: 'POST',
  headers: { authorization: 'Bearer ' + process.env.ADMIN_TOKEN },
});
if (!receipt.ok) throw Error('Sandbox HTTP ' + receipt.status);
if (flag !== '--sem-webhook') {
  const body = JSON.stringify({ pix: [{ txid }] }),
    timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign(
    null,
    Buffer.from(timestamp + '.' + body),
    Buffer.from(process.env.DEMO_SIGNING_KEY_B64, 'base64'),
  ).toString('base64');
  const r = await fetch(base + '/webhook', {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      'x-pix-timestamp': timestamp,
      'x-pix-signature': signature,
    },
  });
  if (!r.ok) throw Error('Webhook HTTP ' + r.status);
}
console.log(
  flag === '--sem-webhook'
    ? 'Recebido no PSP simulado. Aguardando conciliação.'
    : 'Recebimento simulado e webhook processado.',
);
