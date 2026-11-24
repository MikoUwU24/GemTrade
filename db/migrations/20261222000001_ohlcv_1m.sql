-- migrate:up transaction:false
CREATE TABLE ohlcv_1m (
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
SELECT create_hypertable('ohlcv_1m', by_range('ts', INTERVAL '7 days'));
ALTER TABLE ohlcv_1m SET (timescaledb.compress, timescaledb.compress_segmentby = 'symbol', timescaledb.compress_orderby = 'ts');
SELECT add_compression_policy('ohlcv_1m', INTERVAL '30 days');

-- time_bucket on timestamptz aligns to UTC; VN session opens (09:00 / 13:00 ICT = 02:00 / 06:00 UTC)
-- sit on 5m/15m/1h boundaries, so no origin or offset is needed.
CREATE MATERIALIZED VIEW ohlcv_5m WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT symbol, time_bucket(INTERVAL '5 minutes', ts) AS ts,
  first(open, ts) AS open, max(high) AS high, min(low) AS low, last(close, ts) AS close, sum(volume)::bigint AS volume
FROM ohlcv_1m GROUP BY symbol, time_bucket(INTERVAL '5 minutes', ts) WITH NO DATA;

CREATE MATERIALIZED VIEW ohlcv_15m WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT symbol, time_bucket(INTERVAL '15 minutes', ts) AS ts,
  first(open, ts) AS open, max(high) AS high, min(low) AS low, last(close, ts) AS close, sum(volume)::bigint AS volume
FROM ohlcv_1m GROUP BY symbol, time_bucket(INTERVAL '15 minutes', ts) WITH NO DATA;

CREATE MATERIALIZED VIEW ohlcv_1h WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT symbol, time_bucket(INTERVAL '1 hour', ts) AS ts,
  first(open, ts) AS open, max(high) AS high, min(low) AS low, last(close, ts) AS close, sum(volume)::bigint AS volume
FROM ohlcv_1m GROUP BY symbol, time_bucket(INTERVAL '1 hour', ts) WITH NO DATA;

SELECT add_continuous_aggregate_policy('ohlcv_5m', start_offset => INTERVAL '2 hours', end_offset => NULL, schedule_interval => INTERVAL '1 minute');
SELECT add_continuous_aggregate_policy('ohlcv_15m', start_offset => INTERVAL '2 hours', end_offset => NULL, schedule_interval => INTERVAL '1 minute');
SELECT add_continuous_aggregate_policy('ohlcv_1h', start_offset => INTERVAL '2 hours', end_offset => NULL, schedule_interval => INTERVAL '1 minute');

-- migrate:down transaction:false
DROP MATERIALIZED VIEW ohlcv_1h;
DROP MATERIALIZED VIEW ohlcv_15m;
DROP MATERIALIZED VIEW ohlcv_5m;
DROP TABLE ohlcv_1m;
