-- migrate:up transaction:false
-- One-time full refresh of late 1m bars left below the watermark by the old 2-hour policy window.
CALL refresh_continuous_aggregate('ohlcv_1h', NULL, NULL);

-- migrate:down
-- Nothing to undo: the refresh only materialized what ohlcv_1m already holds.
