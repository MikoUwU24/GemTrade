-- migrate:up
-- A-M1 (F-31, BR-172): `market` and `currency` default independently ('vn', 'VND'), so an insert
-- that sets market = 'us' but forgets the currency stored a US stock in VND. Tie the currency to
-- the market. The symbol-suffix half of A-M1 is not enforced here: a CHECK is evaluated before
-- ON CONFLICT, so it would turn the VN writer's guarded no-op upsert of a colliding US symbol
-- (`WHERE instruments.market = 'vn'`, RF1) into an error that aborts the VN batch.
ALTER TABLE instruments
  ADD CONSTRAINT instruments_market_currency_check
    CHECK (currency = CASE market WHEN 'vn' THEN 'VND' ELSE 'USD' END);

-- migrate:down
ALTER TABLE instruments DROP CONSTRAINT instruments_market_currency_check;
