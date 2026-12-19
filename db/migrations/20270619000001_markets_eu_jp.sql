-- migrate:up
-- F-31 (BR-170, BR-172, D1): widen the market, currency and exchange checks for XETRA, LSE,
-- Euronext Paris and TSE. Constraint names read from `\d+` on gemtrade_test (Postgres defaults
-- for the inline CHECKs of 20270607000001/…02/…03, explicit name of 20270607000012).
ALTER TABLE instruments
  DROP CONSTRAINT instruments_market_check,
  ADD CONSTRAINT instruments_market_check CHECK (market IN ('vn', 'us', 'xetra', 'lse', 'paris', 'tse')),
  DROP CONSTRAINT instruments_currency_check,
  ADD CONSTRAINT instruments_currency_check CHECK (currency IN ('VND', 'USD', 'EUR', 'GBP', 'JPY')),
  DROP CONSTRAINT instruments_exchange_check,
  ADD CONSTRAINT instruments_exchange_check CHECK (
    exchange IN ('HOSE', 'HNX', 'UPCOM', 'INDEX', 'NYSE', 'NASDAQ', 'XETRA', 'LSE', 'EPA', 'TSE')
  ),
  DROP CONSTRAINT instruments_market_currency_check,
  ADD CONSTRAINT instruments_market_currency_check CHECK (
    currency = CASE market
      WHEN 'vn' THEN 'VND' WHEN 'us' THEN 'USD' WHEN 'lse' THEN 'GBP' WHEN 'tse' THEN 'JPY' ELSE 'EUR'
    END
  );

ALTER TABLE orders
  DROP CONSTRAINT orders_market_check,
  ADD CONSTRAINT orders_market_check CHECK (
    market IN ('HOSE', 'HNX', 'UPCOM', 'DERIVATIVES', 'NYSE', 'NASDAQ', 'XETRA', 'LSE', 'EPA', 'TSE')
  );

ALTER TABLE trading_calendar
  DROP CONSTRAINT trading_calendar_market_check,
  ADD CONSTRAINT trading_calendar_market_check CHECK (market IN ('vn', 'us', 'xetra', 'lse', 'paris', 'tse'));

-- migrate:down
-- Note: fails if EU/JP rows exist.
ALTER TABLE trading_calendar
  DROP CONSTRAINT trading_calendar_market_check,
  ADD CONSTRAINT trading_calendar_market_check CHECK (market IN ('vn', 'us'));
ALTER TABLE orders
  DROP CONSTRAINT orders_market_check,
  ADD CONSTRAINT orders_market_check CHECK (market IN ('HOSE', 'HNX', 'UPCOM', 'DERIVATIVES', 'NYSE', 'NASDAQ'));
ALTER TABLE instruments
  DROP CONSTRAINT instruments_market_currency_check,
  ADD CONSTRAINT instruments_market_currency_check CHECK (currency = CASE market WHEN 'vn' THEN 'VND' ELSE 'USD' END),
  DROP CONSTRAINT instruments_exchange_check,
  ADD CONSTRAINT instruments_exchange_check CHECK (exchange IN ('HOSE', 'HNX', 'UPCOM', 'INDEX', 'NYSE', 'NASDAQ')),
  DROP CONSTRAINT instruments_currency_check,
  ADD CONSTRAINT instruments_currency_check CHECK (currency IN ('VND', 'USD')),
  DROP CONSTRAINT instruments_market_check,
  ADD CONSTRAINT instruments_market_check CHECK (market IN ('vn', 'us'));
