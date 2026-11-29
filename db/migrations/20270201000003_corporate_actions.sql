-- migrate:up
CREATE TABLE corporate_action_observations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('dnse', 'vnstock', 'manual')),
  symbol text NOT NULL REFERENCES instruments(symbol),
  kind text NOT NULL CHECK (kind IN ('cash_dividend', 'stock_dividend', 'bonus_shares')),
  kind_class text GENERATED ALWAYS AS (CASE WHEN kind = 'cash_dividend' THEN 'cash' ELSE 'shares' END) STORED,
  ex_date date NOT NULL,
  record_date date NULL,
  payment_date date NULL,
  cash_per_share bigint NULL CHECK (cash_per_share > 0),
  ratio_numerator integer NULL CHECK (ratio_numerator > 0),
  ratio_denominator integer NULL CHECK (ratio_denominator > 0),
  raw jsonb NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, symbol, kind_class, ex_date),
  CHECK ((kind = 'cash_dividend') = (cash_per_share IS NOT NULL)),
  CHECK ((kind = 'cash_dividend') = (ratio_numerator IS NULL AND ratio_denominator IS NULL))
);

CREATE TABLE corporate_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  symbol text NOT NULL REFERENCES instruments(symbol),
  kind text NOT NULL CHECK (kind IN ('cash_dividend', 'stock_dividend', 'bonus_shares')),
  kind_class text GENERATED ALWAYS AS (CASE WHEN kind = 'cash_dividend' THEN 'cash' ELSE 'shares' END) STORED,
  ex_date date NOT NULL,
  record_date date NULL,
  payment_date date NULL,
  cash_per_share bigint NULL CHECK (cash_per_share > 0),
  ratio_numerator integer NULL CHECK (ratio_numerator > 0),
  ratio_denominator integer NULL CHECK (ratio_denominator > 0),
  source text NOT NULL CHECK (source IN ('dnse', 'vnstock', 'manual')),
  status text NOT NULL CHECK (status IN ('confirmed', 'single_source', 'conflict', 'manual')),
  status_reason text NULL,
  note text NULL,
  reconciled_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (symbol, kind_class, ex_date),
  CHECK ((kind = 'cash_dividend') = (cash_per_share IS NOT NULL)),
  CHECK ((kind = 'cash_dividend') = (ratio_numerator IS NULL AND ratio_denominator IS NULL)),
  CHECK (payment_date IS NULL OR (kind = 'cash_dividend' AND payment_date >= ex_date)),
  CHECK (record_date IS NULL OR record_date >= ex_date),
  CHECK (applied_at IS NULL OR status <> 'conflict'),
  CHECK ((source = 'manual') = (status = 'manual'))
);

CREATE INDEX corporate_actions_unapplied
  ON corporate_actions (ex_date)
  WHERE applied_at IS NULL;

CREATE TABLE instrument_settlements (
  symbol text PRIMARY KEY REFERENCES instruments(symbol),
  settled_on date NOT NULL,
  settlement_price bigint NOT NULL CHECK (settlement_price > 0),
  closes_source text NOT NULL CHECK (closes_source IN ('ohlcv_1d_raw', 'ohlcv_1d')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- migrate:down
-- Note: drops corporate_actions, corporate_action_observations, and instrument_settlements with all their data.
DROP TABLE instrument_settlements;
DROP INDEX corporate_actions_unapplied;
DROP TABLE corporate_actions;
DROP TABLE corporate_action_observations;
