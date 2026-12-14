-- migrate:up
-- A-M1 (F-31, BR-170): `market` defaults to 'vn', so an insert that forgets it would put a US
-- symbol into every VN job (RF1 filters on market = 'vn'). Tie market, currency and the `.US`
-- suffix together so such a row is rejected instead (fail closed).
ALTER TABLE instruments
  ADD CONSTRAINT instruments_market_suffix_check
    CHECK ((market = 'us') = (right(symbol, 3) = '.US')),
  ADD CONSTRAINT instruments_market_currency_check
    CHECK (currency = CASE market WHEN 'vn' THEN 'VND' ELSE 'USD' END);

-- migrate:down
ALTER TABLE instruments
  DROP CONSTRAINT instruments_market_currency_check,
  DROP CONSTRAINT instruments_market_suffix_check;
