-- migrate:up
CREATE TABLE foreign_flows_daily (
  symbol text NOT NULL REFERENCES instruments(symbol),
  date date NOT NULL,
  buy_volume bigint NOT NULL CHECK (buy_volume >= 0),
  buy_value bigint NOT NULL CHECK (buy_value >= 0),
  sell_volume bigint NOT NULL CHECK (sell_volume >= 0),
  sell_value bigint NOT NULL CHECK (sell_value >= 0),
  room_remaining bigint NULL,
  source text NOT NULL DEFAULT 'dnse',
  ingested_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, date)
);
CREATE INDEX foreign_flows_daily_date_idx ON foreign_flows_daily (date);

-- migrate:down
DROP TABLE foreign_flows_daily;
