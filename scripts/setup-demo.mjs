import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const secret = () => randomBytes(32).toString('base64url');
const key = () => randomBytes(32).toString('base64');
const pair = generateKeyPairSync('ed25519');
const exported = (k, type) => Buffer.from(k.export({ format: 'pem', type })).toString('base64');
const admin = secret(),
  seller = secret(),
  db = secret(),
  redis = secret();
const id = '00000000-0000-4000-8000-000000000002';
const env = {
  PIX_MODE: 'sandbox',
  PORT: 3000,
  POSTGRES_PASSWORD: db,
  REDIS_PASSWORD: redis,
  DATABASE_URL: 'postgresql://pix:' + db + '@127.0.0.1:5432/pix',
  REDIS_URL: 'redis://:' + redis + '@127.0.0.1:6379',
  ADMIN_TOKEN: admin,
  SELLER_TOKEN: seller,
  SELLER_ID: id,
  INITIAL_RECEIVER_REF: 'DEMO',
  SELLER_DAILY_LIMIT_CENTS: 5000000,
  ACCOUNT_DAILY_LIMIT_CENTS: 5000000,
  RECEIVER_DEMO_SELLER_ID: id,
  RECEIVER_DEMO_PROFILE: 'DEMO',
  RECEIVER_DEMO_PIX_KEY: 'demo-recebedor@example.invalid',
  WEBHOOK_CIDRS: '127.0.0.1/32,::1/128',
  WEBHOOK_PUBLIC_KEY_B64: exported(pair.publicKey, 'spki'),
  DEMO_SIGNING_KEY_B64: exported(pair.privateKey, 'pkcs8'),
  DATA_KEY_B64: key(),
  INDEX_KEY_B64: key(),
  ALERT_CENTS: 1000000,
};
writeFileSync(
  '.env',
  Object.entries(env)
    .map(([k, v]) => k + '=' + v)
    .join('\n') + '\n',
  { flag: 'wx', mode: 0o600 },
);
console.log('.env de demonstração criado. Guarde os tokens localmente.');
