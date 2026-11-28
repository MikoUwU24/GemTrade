-- migrate:up
CREATE TABLE paper_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('system', 'base', 'derivatives')),
  purpose text NOT NULL DEFAULT 'personal' CHECK (purpose IN ('system', 'personal', 'competition')),
  period_no integer NOT NULL DEFAULT 1 CHECK (period_no > 0),
  initial_cash bigint NOT NULL CHECK (initial_cash >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'system') = (user_id IS NULL))
);

CREATE UNIQUE INDEX paper_accounts_one_active_personal
  ON paper_accounts (user_id, kind)
  WHERE status = 'active' AND purpose = 'personal';

INSERT INTO paper_accounts (id, user_id, kind, purpose, period_no, initial_cash, status)
VALUES ('00000000-0000-0000-0000-000000000000', NULL, 'system', 'system', 1, 0, 'active');

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  client_order_id text NOT NULL CHECK (client_order_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  symbol text NOT NULL REFERENCES instruments(symbol),
  market text NOT NULL CHECK (market IN ('HOSE', 'HNX', 'UPCOM')),
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  type text NOT NULL CHECK (type IN ('LO', 'MKT', 'ATO', 'ATC')),
  qty integer NOT NULL CHECK (qty > 0),
  limit_price bigint NULL CHECK (limit_price > 0),
  hold_price bigint NULL CHECK (hold_price > 0),
  held_cash_remaining bigint NOT NULL DEFAULT 0 CHECK (held_cash_remaining >= 0),
  request_fingerprint text NOT NULL CHECK (length(request_fingerprint) BETWEEN 1 AND 128),
  filled_qty integer NOT NULL DEFAULT 0 CHECK (filled_qty >= 0 AND filled_qty <= qty),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partially_filled', 'filled', 'cancelled', 'expired')),
  origin text NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'liquidation')),
  placed_at timestamptz NOT NULL,
  eligible_from timestamptz NOT NULL,
  trading_date date NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, client_order_id),
  CHECK ((type = 'LO') = (limit_price IS NOT NULL)),
  CHECK ((side = 'buy') = (hold_price IS NOT NULL)),
  CHECK (status <> 'filled' OR filled_qty = qty)
);

CREATE INDEX orders_open_by_symbol
  ON orders (symbol, trading_date)
  WHERE status IN ('open', 'partially_filled');

CREATE INDEX orders_open_by_market
  ON orders (market, trading_date)
  WHERE status IN ('open', 'partially_filled');

CREATE INDEX orders_account_date
  ON orders (account_id, trading_date DESC, placed_at DESC);

CREATE TABLE fills (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  bar_ts timestamptz NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  price bigint NOT NULL CHECK (price > 0),
  fee bigint NOT NULL CHECK (fee >= 0),
  tax bigint NOT NULL CHECK (tax >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, bar_ts)
);

CREATE TABLE cash_balances (
  account_id uuid PRIMARY KEY REFERENCES paper_accounts(id) ON DELETE CASCADE,
  available bigint NOT NULL DEFAULT 0 CHECK (available >= 0),
  held bigint NOT NULL DEFAULT 0 CHECK (held >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE positions (
  account_id uuid NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  symbol text NOT NULL REFERENCES instruments(symbol),
  qty_available bigint NOT NULL DEFAULT 0 CHECK (qty_available >= 0),
  qty_held bigint NOT NULL DEFAULT 0 CHECK (qty_held >= 0),
  qty_pending bigint NOT NULL DEFAULT 0 CHECK (qty_pending >= 0),
  avg_cost bigint NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, symbol)
);

-- migrate:down
DROP TABLE positions;
DROP TABLE cash_balances;
DROP TABLE fills;
DROP TABLE orders;
DROP TABLE paper_accounts;
