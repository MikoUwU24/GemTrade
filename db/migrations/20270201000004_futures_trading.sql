-- migrate:up
CREATE TABLE futures_balances (
  account_id uuid PRIMARY KEY REFERENCES paper_accounts(id) ON DELETE CASCADE,
  cash bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE futures_positions (
  account_id uuid REFERENCES paper_accounts(id) ON DELETE CASCADE,
  symbol text REFERENCES instruments(symbol),
  net_qty integer NOT NULL DEFAULT 0,
  avg_price bigint NOT NULL DEFAULT 0 CHECK (avg_price >= 0),
  last_settle_price bigint NULL CHECK (last_settle_price > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, symbol)
);

ALTER TABLE orders DROP CONSTRAINT orders_market_check,
  ADD CONSTRAINT orders_market_check CHECK (market IN ('HOSE', 'HNX', 'UPCOM', 'DERIVATIVES')),
  DROP CONSTRAINT orders_check2,
  ADD CONSTRAINT orders_hold_price_side_check CHECK (market = 'DERIVATIVES' OR ((side = 'buy') = (hold_price IS NOT NULL))),
  ADD COLUMN margin_price bigint NULL CHECK (margin_price > 0),
  ADD COLUMN requested_symbol text NULL,
  ADD CONSTRAINT orders_requested_symbol_check CHECK (
    requested_symbol IS NULL OR (market = 'DERIVATIVES' AND requested_symbol IN ('VN30F1M', 'VN30F2M'))
  ),
  ADD CONSTRAINT orders_margin_price_market_check CHECK ((market = 'DERIVATIVES') = (margin_price IS NOT NULL)),
  ADD CONSTRAINT orders_derivatives_no_hold_check CHECK (
    market <> 'DERIVATIVES' OR (hold_price IS NULL AND held_cash_remaining = 0)
  );

-- migrate:down
-- Note: fails if DERIVATIVES orders exist.
ALTER TABLE orders
  DROP CONSTRAINT orders_derivatives_no_hold_check,
  DROP CONSTRAINT orders_margin_price_market_check,
  DROP CONSTRAINT orders_requested_symbol_check,
  DROP COLUMN requested_symbol,
  DROP COLUMN margin_price,
  DROP CONSTRAINT orders_hold_price_side_check,
  ADD CONSTRAINT orders_check2 CHECK ((side = 'buy') = (hold_price IS NOT NULL)),
  DROP CONSTRAINT orders_market_check,
  ADD CONSTRAINT orders_market_check CHECK (market IN ('HOSE', 'HNX', 'UPCOM'));

DROP TABLE futures_positions;
DROP TABLE futures_balances;
