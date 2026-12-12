-- migrate:up transaction:false
CREATE TABLE ohlcv_15m_delayed (
  symbol  text NOT NULL REFERENCES instruments(symbol),
  ts      timestamptz NOT NULL,
  open    bigint NOT NULL,
  high    bigint NOT NULL,
  low     bigint NOT NULL,
  close   bigint NOT NULL,
  volume  bigint NOT NULL CHECK (volume >= 0),
  PRIMARY KEY (symbol, ts),
  CHECK (high >= low AND high >= open AND high >= close AND low <= open AND low <= close)
);
SELECT create_hypertable('ohlcv_15m_delayed', by_range('ts', INTERVAL '7 days'));
ALTER TABLE ohlcv_15m_delayed SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'symbol',
  timescaledb.compress_orderby = 'ts'
);
SELECT add_compression_policy('ohlcv_15m_delayed', INTERVAL '30 days');

-- migrate:down transaction:false
DROP TABLE ohlcv_15m_delayed;
