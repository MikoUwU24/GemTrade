-- migrate:up
-- VN callers upsert cash_balances by account_id. Each international wallet
-- instead projects the ledger independently in its own currency's minor unit.
CREATE TABLE wallet_balances (
  account_id uuid NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  currency text NOT NULL CHECK (currency IN ('USD', 'EUR', 'GBP', 'JPY')),
  available bigint NOT NULL DEFAULT 0 CHECK (available >= 0),
  held bigint NOT NULL DEFAULT 0 CHECK (held >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, currency)
);

-- migrate:down
DROP TABLE wallet_balances;
