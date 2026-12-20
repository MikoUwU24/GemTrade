-- migrate:up
-- F-31 (BR-172): some LSE lines trade in USD or EUR instead of pence. Their prices are cents of
-- that currency and their orders use that wallet (`quoteUnitsOf` in packages/contracts).
ALTER TABLE instruments
  DROP CONSTRAINT instruments_market_currency_check,
  ADD CONSTRAINT instruments_market_currency_check CHECK (
    CASE market
      WHEN 'vn' THEN currency = 'VND'
      WHEN 'us' THEN currency = 'USD'
      WHEN 'lse' THEN currency IN ('GBP', 'USD', 'EUR')
      WHEN 'tse' THEN currency = 'JPY'
      ELSE currency = 'EUR'
    END
  );

UPDATE instruments SET currency = 'USD' WHERE symbol IN ('CPG.L', 'IHG.L');
UPDATE instruments SET currency = 'EUR' WHERE symbol = 'MTLN.L';

-- migrate:down
UPDATE instruments SET currency = 'GBP' WHERE market = 'lse';
ALTER TABLE instruments
  DROP CONSTRAINT instruments_market_currency_check,
  ADD CONSTRAINT instruments_market_currency_check CHECK (
    currency = CASE market
      WHEN 'vn' THEN 'VND' WHEN 'us' THEN 'USD' WHEN 'lse' THEN 'GBP' WHEN 'tse' THEN 'JPY' ELSE 'EUR'
    END
  );
