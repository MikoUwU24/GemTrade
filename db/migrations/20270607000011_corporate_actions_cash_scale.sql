-- migrate:up
-- I5 (F-31, BR-195): `cash_per_share` is in the paying currency's minor unit times
-- 10^cash_per_share_scale. VN rows stay 0 (VND per share). US Yahoo dividends use 2 (1/10,000 USD),
-- and the payout is floor(qty x cash_per_share / 10^scale) per holding.
ALTER TABLE corporate_actions
  ADD COLUMN cash_per_share_scale smallint NOT NULL DEFAULT 0
    CHECK (cash_per_share_scale IN (0, 2));

UPDATE corporate_actions
SET cash_per_share = cash_per_share * 100,
    cash_per_share_scale = 2
WHERE source = 'yahoo'
  AND kind = 'cash_dividend';

-- migrate:down
UPDATE corporate_actions
SET cash_per_share = GREATEST(cash_per_share / 100, 1)
WHERE cash_per_share_scale = 2;

ALTER TABLE corporate_actions DROP COLUMN cash_per_share_scale;
