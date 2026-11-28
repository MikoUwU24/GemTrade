-- migrate:up
ALTER TABLE market_rule_sets DROP CONSTRAINT market_rule_sets_scope_check,
  ADD CONSTRAINT market_rule_sets_scope_check CHECK (
    scope IN ('HOSE', 'HNX', 'UPCOM', 'CW', 'VN30F', 'FEES', 'MATCHING', 'CORPORATE')
  );

INSERT INTO market_rule_sets (scope, effective_from, params) VALUES
  (
    'VN30F',
    '2000-01-01',
    '{"lotSize":1,"tickSizes":[{"minPrice":0,"tick":1}],"bandBps":700,"initialMarginBps":1700,"feePerContract":20000,"taxBps":5}'::jsonb
  ),
  (
    'CORPORATE',
    '2000-01-01',
    '{"cashPaymentFallbackDays":15,"stockDividendLockDays":20,"primarySource":"dnse"}'::jsonb
  );

-- migrate:down
-- Note: fails if rows with scope = 'CORPORATE' exist outside these seeded rows.
DELETE FROM market_rule_sets WHERE scope IN ('VN30F', 'CORPORATE') AND effective_from = '2000-01-01';
ALTER TABLE market_rule_sets DROP CONSTRAINT market_rule_sets_scope_check,
  ADD CONSTRAINT market_rule_sets_scope_check CHECK (
    scope IN ('HOSE', 'HNX', 'UPCOM', 'CW', 'VN30F', 'FEES', 'MATCHING')
  );
