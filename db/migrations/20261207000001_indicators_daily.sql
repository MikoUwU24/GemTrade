-- migrate:up
CREATE TABLE indicators_daily (
  symbol       text NOT NULL REFERENCES instruments(symbol),
  date         date NOT NULL,
  sma20        double precision,
  sma50        double precision,
  sma200       double precision,
  ema12        double precision,
  ema26        double precision,
  rsi14        double precision,
  macd         double precision,
  macd_signal  double precision,
  macd_hist    double precision,
  bb_upper     double precision,
  bb_middle    double precision,
  bb_lower     double precision,
  stoch_k      double precision,
  stoch_d      double precision,
  atr14        double precision,
  volume_ma20  double precision,
  computed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, date)
);
SELECT create_hypertable('indicators_daily', by_range('date', INTERVAL '1 year'));

-- migrate:down
DROP TABLE indicators_daily;
