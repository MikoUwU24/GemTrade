-- migrate:up
CREATE TABLE fx_rates (
  pair   text NOT NULL CHECK (pair IN ('EURUSD', 'GBPUSD', 'USDJPY')),
  ts     timestamptz NOT NULL,
  rate   numeric(18,8) NOT NULL CHECK (rate > 0),
  source text NOT NULL,
  PRIMARY KEY (pair, ts)
);

CREATE TABLE fx_orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  client_order_id text NOT NULL CHECK (client_order_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  from_currency   text NOT NULL CHECK (from_currency IN ('USD', 'EUR', 'GBP', 'JPY')),
  to_currency     text NOT NULL CHECK (to_currency IN ('USD', 'EUR', 'GBP', 'JPY')),
  amount_from     bigint NOT NULL CHECK (amount_from > 0),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'filled', 'cancelled', 'expired')),
  placed_at       timestamptz NOT NULL,
  filled_at       timestamptz NULL,
  rate            numeric(18,8) NULL CHECK (rate > 0),
  amount_to       bigint NULL CHECK (amount_to > 0),
  UNIQUE (account_id, client_order_id),
  CHECK (from_currency <> to_currency)
);

CREATE INDEX fx_orders_pending
  ON fx_orders (placed_at)
  WHERE status = 'pending';

ALTER TABLE corporate_actions
  DROP CONSTRAINT corporate_actions_source_check,
  ADD CONSTRAINT corporate_actions_source_check CHECK (
    source IN ('dnse', 'vnstock', 'manual', 'yahoo')
  ),
  DROP CONSTRAINT corporate_actions_kind_check,
  ADD CONSTRAINT corporate_actions_kind_check CHECK (
    kind IN ('cash_dividend', 'stock_dividend', 'bonus_shares', 'split')
  );

-- migrate:down
-- Note: fails if corporate_actions rows with source='yahoo' or kind='split' exist.
ALTER TABLE corporate_actions
  DROP CONSTRAINT corporate_actions_kind_check,
  ADD CONSTRAINT corporate_actions_kind_check CHECK (
    kind IN ('cash_dividend', 'stock_dividend', 'bonus_shares')
  ),
  DROP CONSTRAINT corporate_actions_source_check,
  ADD CONSTRAINT corporate_actions_source_check CHECK (
    source IN ('dnse', 'vnstock', 'manual')
  );

DROP INDEX fx_orders_pending;
DROP TABLE fx_orders;
DROP TABLE fx_rates;
