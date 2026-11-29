BEGIN;
CREATE TABLE fee_tiers (
  name text PRIMARY KEY,
  fee_cents integer NOT NULL CHECK (fee_cents BETWEEN 0 AND 99999999)
);
INSERT INTO fee_tiers VALUES ('standard',50),('premium',50);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('seller','admin')),
  tier text NOT NULL DEFAULT 'standard' REFERENCES fee_tiers(name),
  token_hash bytea NOT NULL UNIQUE,
  daily_limit_cents bigint NOT NULL CHECK (daily_limit_cents > 0)
);
CREATE UNIQUE INDEX one_admin ON users(role) WHERE role='admin';
CREATE TABLE accounts_pool (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES users(id),
  profile text NOT NULL,
  key_cipher text NOT NULL,
  key_fingerprint bytea NOT NULL UNIQUE,
  daily_limit_cents bigint NOT NULL CHECK (daily_limit_cents > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,seller_id)
);
CREATE UNIQUE INDEX one_active_receiver ON accounts_pool(seller_id) WHERE active;
CREATE TABLE wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id)
);
CREATE TABLE wallet_balance_buckets (
  wallet_id uuid NOT NULL REFERENCES wallets(id),
  bucket smallint NOT NULL CHECK (bucket BETWEEN 0 AND 63),
  balance_cents numeric(24,0) NOT NULL CHECK (balance_cents >= 0),
  PRIMARY KEY(wallet_id,bucket)
);
CREATE VIEW wallet_balances AS
  SELECT w.id,w.user_id,COALESCE(sum(b.balance_cents),0) AS balance_cents
  FROM wallets w LEFT JOIN wallet_balance_buckets b ON w.id=b.wallet_id GROUP BY w.id;
-- Orçamento por vendedor sobrevive à substituição de sua conta.
CREATE TABLE seller_days (
  seller_id uuid NOT NULL REFERENCES users(id), day date NOT NULL,
  allocated_cents bigint NOT NULL CHECK (allocated_cents >= 0), PRIMARY KEY(seller_id,day)
);
CREATE TABLE account_days (
  account_id uuid NOT NULL REFERENCES accounts_pool(id), day date NOT NULL,
  allocated_cents bigint NOT NULL CHECK (allocated_cents >= 0), PRIMARY KEY(account_id,day)
);
CREATE TABLE transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id text NOT NULL UNIQUE CHECK (length(external_id) BETWEEN 1 AND 120),
  txid varchar(35) NOT NULL UNIQUE CHECK (txid ~ '^[a-zA-Z0-9]{26,35}$'),
  seller_id uuid NOT NULL REFERENCES users(id), account_id uuid NOT NULL,
  FOREIGN KEY(account_id,seller_id) REFERENCES accounts_pool(id,seller_id),
  amount_cents integer NOT NULL CHECK (amount_cents BETWEEN 1 AND 99999999),
  fee_cents integer NOT NULL CHECK (fee_cents >= 0 AND fee_cents < amount_cents),
  status text NOT NULL DEFAULT 'creating' CHECK (status IN ('creating','pending','paid','review','closed')),
  qr_cipher text, end_to_end_id text UNIQUE, paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), allocation_day date NOT NULL,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (status='paid' AND end_to_end_id IS NOT NULL AND paid_at IS NOT NULL)
    OR (status<>'paid' AND end_to_end_id IS NULL AND paid_at IS NULL)
  )
);
CREATE INDEX tx_due ON transactions(next_check_at,id) WHERE status IN ('creating','pending');
CREATE INDEX tx_by_owner ON transactions(seller_id,created_at DESC);
CREATE TABLE wallet_entries (
  transaction_id uuid NOT NULL REFERENCES transactions(id),
  kind text NOT NULL CHECK (kind IN ('seller_net','admin_fee')),
  wallet_id uuid NOT NULL REFERENCES wallets(id),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  PRIMARY KEY(transaction_id,kind)
);
CREATE INDEX fee_total ON wallet_entries(amount_cents) WHERE kind='admin_fee';
CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event text NOT NULL, suspicious boolean NOT NULL DEFAULT false,
  actor_id uuid REFERENCES users(id), transaction_id uuid REFERENCES transactions(id),
  created_at timestamptz NOT NULL DEFAULT now(), details jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_suspicious ON audit_logs(id DESC) WHERE suspicious;
-- PSP simulado. O adaptador bancário não consulta essa tabela.
CREATE TABLE sandbox_charges (
  txid text PRIMARY KEY REFERENCES transactions(txid), amount_cents integer NOT NULL,
  end_to_end_id text UNIQUE, paid_at timestamptz
);
COMMIT;
