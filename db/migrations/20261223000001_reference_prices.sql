-- migrate:up
-- ref/ceil/floor per trading date from DNSE security_definition (seed-reference), scaled like
-- ticks (ADR-14). The realtime processor prefers it over yesterday's ohlcv_1d close: CW and
-- futures have no daily bars, and the CW band follows the underlying, not a flat percentage.
CREATE TABLE reference_prices (
  symbol text NOT NULL REFERENCES instruments (symbol),
  trading_date date NOT NULL,
  ref bigint NOT NULL CHECK (ref > 0),
  ceil bigint NOT NULL,
  floor bigint NOT NULL,
  source text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, trading_date),
  CHECK (floor <= ref AND ref <= ceil)
);

CREATE INDEX reference_prices_trading_date_idx ON reference_prices (trading_date);

-- migrate:down
DROP TABLE reference_prices;
