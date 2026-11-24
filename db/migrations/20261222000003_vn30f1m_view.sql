-- migrate:up
-- No status filter: last_trading_date alone decides, so a historical as_of stays correct.
-- Alias is computed from last_trading_date, not DNSE's symbolType hint, so it rolls on the right day.
CREATE FUNCTION continuous_futures_on(as_of date)
RETURNS TABLE (alias text, symbol text)
LANGUAGE sql STABLE AS $$
  WITH live AS (
    SELECT f.symbol,
           row_number() OVER (ORDER BY f.last_trading_date, f.symbol) AS position
    FROM future_details f
    WHERE f.underlying_index = 'VN30'
      AND f.last_trading_date >= as_of
  )
  SELECT CASE position WHEN 1 THEN 'VN30F1M' ELSE 'VN30F2M' END, live.symbol
  FROM live
  WHERE position <= 2
$$;

CREATE VIEW continuous_futures AS
SELECT alias, symbol
FROM continuous_futures_on((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date);

-- migrate:down
DROP VIEW continuous_futures;
DROP FUNCTION continuous_futures_on(date);
