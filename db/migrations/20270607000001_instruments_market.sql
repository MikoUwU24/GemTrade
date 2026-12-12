-- migrate:up
ALTER TABLE instruments
  ADD COLUMN market text NOT NULL DEFAULT 'vn' CHECK (market IN ('vn', 'us')),
  ADD COLUMN currency text NOT NULL DEFAULT 'VND' CHECK (currency IN ('VND', 'USD')),
  DROP CONSTRAINT instruments_exchange_check,
  ADD CONSTRAINT instruments_exchange_check CHECK (
    exchange IN ('HOSE', 'HNX', 'UPCOM', 'INDEX', 'NYSE', 'NASDAQ')
  );

CREATE INDEX instruments_market ON instruments (market);

-- migrate:down
-- Note: fails if rows with NYSE or NASDAQ exist.
DROP INDEX instruments_market;

ALTER TABLE instruments
  DROP CONSTRAINT instruments_exchange_check,
  ADD CONSTRAINT instruments_exchange_check CHECK (
    exchange IN ('HOSE', 'HNX', 'UPCOM', 'INDEX')
  ),
  DROP COLUMN currency,
  DROP COLUMN market;
