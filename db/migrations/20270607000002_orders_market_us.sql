-- migrate:up
ALTER TABLE orders
  DROP CONSTRAINT orders_market_check,
  ADD CONSTRAINT orders_market_check CHECK (
    market IN ('HOSE', 'HNX', 'UPCOM', 'DERIVATIVES', 'NYSE', 'NASDAQ')
  );

-- migrate:down
-- Note: fails if NYSE or NASDAQ orders exist.
ALTER TABLE orders
  DROP CONSTRAINT orders_market_check,
  ADD CONSTRAINT orders_market_check CHECK (
    market IN ('HOSE', 'HNX', 'UPCOM', 'DERIVATIVES')
  );
