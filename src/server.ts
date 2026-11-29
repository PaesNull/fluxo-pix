import { createServer } from 'node:https';
import { config, secretText } from './config.js';
import { makeApp } from './controllers/app.js';
import { pool, redis } from './repositories/db.js';
await redis.connect();
const app = makeApp();
const server =
  config.mode === 'bank'
    ? createServer(
        {
          cert: Buffer.from(secretText('SERVER_CERT_B64'), 'base64'),
          key: Buffer.from(secretText('SERVER_KEY_B64'), 'base64'),
          ca: Buffer.from(secretText('WEBHOOK_CLIENT_CA_B64'), 'base64'),
          minVersion: 'TLSv1.2',
          // Clientes da API usam bearer. O controlador do webhook exige socket.authorized.
          requestCert: true,
          rejectUnauthorized: false,
        },
        app,
      ).listen(config.port)
    : app.listen(config.port);
server.requestTimeout = 45000;
server.headersTimeout = 15000;
console.log('api_listening', config.port, config.mode);
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  server.close(async () => {
    await Promise.allSettled([pool.end(), redis.close()]);
  });
  setTimeout(() => process.exit(1), 30000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
