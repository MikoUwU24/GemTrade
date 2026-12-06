-- migrate:up
CREATE TABLE latest_prices (
  symbol text PRIMARY KEY REFERENCES instruments(symbol),
  close bigint NOT NULL,
  ts timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- migrate:down
DROP TABLE IF EXISTS latest_prices;
