import { generateKeyPairSync, randomBytes } from 'node:crypto';
export function demoEnv() {
  const pair = generateKeyPairSync('ed25519');
  const seller = '00000000-0000-4000-8000-000000000002';
  const secret = () => randomBytes(32).toString('base64url');
  Object.assign(process.env, {
    PIX_MODE: 'sandbox',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://localhost/unused',
    REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost',
    WEBHOOK_CIDRS: '127.0.0.1/32,::1/128',
    WEBHOOK_PUBLIC_KEY_B64: Buffer.from(
      pair.publicKey.export({ format: 'pem', type: 'spki' }),
    ).toString('base64'),
    DATA_KEY_B64: secret(),
    INDEX_KEY_B64: secret(),
    SELLER_ID: seller,
    SELLER_TOKEN: secret(),
    ADMIN_TOKEN: secret(),
    INITIAL_RECEIVER_REF: 'TEST',
    RECEIVER_TEST_SELLER_ID: seller,
    RECEIVER_TEST_PROFILE: 'DEMO',
    RECEIVER_TEST_PIX_KEY: 'test@example.invalid',
    SELLER_DAILY_LIMIT_CENTS: '20000',
    ACCOUNT_DAILY_LIMIT_CENTS: '20000',
    ALERT_CENTS: '5000',
  });
  return pair;
}
