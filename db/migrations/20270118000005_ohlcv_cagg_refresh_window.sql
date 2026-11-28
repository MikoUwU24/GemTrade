-- migrate:up
-- A 2-hour start_offset never materialized 1m bars written more than 2 h after their bucket
-- (replaying a past day, backfill, processor outage): below the watermark the real-time union
-- skips raw rows, so those buckets stayed empty. The policy only re-aggregates invalidated
-- buckets, so a 30-day window costs nothing when no late data arrived. Older backfills need a
-- manual CALL refresh_continuous_aggregate (docs/srs/02-data-plane.md). The one-time catch-up
-- refresh is in 20270118000006..8: dbmate sends a file as one implicit transaction, and
-- refresh_continuous_aggregate refuses to run inside one, so each CALL needs its own file.
SELECT remove_continuous_aggregate_policy('ohlcv_5m');
SELECT remove_continuous_aggregate_policy('ohlcv_15m');
SELECT remove_continuous_aggregate_policy('ohlcv_1h');

SELECT add_continuous_aggregate_policy('ohlcv_5m', start_offset => INTERVAL '30 days', end_offset => NULL, schedule_interval => INTERVAL '1 minute');
SELECT add_continuous_aggregate_policy('ohlcv_15m', start_offset => INTERVAL '30 days', end_offset => NULL, schedule_interval => INTERVAL '1 minute');
SELECT add_continuous_aggregate_policy('ohlcv_1h', start_offset => INTERVAL '30 days', end_offset => NULL, schedule_interval => INTERVAL '1 minute');

-- migrate:down
SELECT remove_continuous_aggregate_policy('ohlcv_5m');
SELECT remove_continuous_aggregate_policy('ohlcv_15m');
SELECT remove_continuous_aggregate_policy('ohlcv_1h');

SELECT add_continuous_aggregate_policy('ohlcv_5m', start_offset => INTERVAL '2 hours', end_offset => NULL, schedule_interval => INTERVAL '1 minute');
SELECT add_continuous_aggregate_policy('ohlcv_15m', start_offset => INTERVAL '2 hours', end_offset => NULL, schedule_interval => INTERVAL '1 minute');
SELECT add_continuous_aggregate_policy('ohlcv_1h', start_offset => INTERVAL '2 hours', end_offset => NULL, schedule_interval => INTERVAL '1 minute');
