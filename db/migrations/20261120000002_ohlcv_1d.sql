-- migrate:up
CREATE TABLE ohlcv_1d (
  symbol       text NOT NULL REFERENCES instruments(symbol),
  date         date NOT NULL,
  open         bigint NOT NULL,
  high         bigint NOT NULL,
  low          bigint NOT NULL,
  close        bigint NOT NULL,
  volume       bigint NOT NULL,
  source       text NOT NULL,
  ingested_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, date)
);
SELECT create_hypertable('ohlcv_1d', by_range('date', INTERVAL '1 year'));
ALTER TABLE ohlcv_1d SET (timescaledb.compress, timescaledb.compress_segmentby = 'symbol', timescaledb.compress_orderby = 'date');
SELECT add_compression_policy('ohlcv_1d', INTERVAL '180 days');

-- migrate:down
DROP TABLE ohlcv_1d;
