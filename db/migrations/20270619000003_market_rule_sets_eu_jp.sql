-- migrate:up
-- F-31 (D7, D8, E2, E3): rule sets for XETRA, LSE, Euronext Paris and TSE. Rows equal
-- packages/contracts/market-rules/seed.json (market-rules.db.test.ts checks it). TSE tick and
-- daily price-limit tables are in tenths of a yen (price_scale 1) and must be checked by the owner
-- against the published JPX tables before merge.
ALTER TABLE market_rule_sets
  DROP CONSTRAINT market_rule_sets_scope_check,
  ADD CONSTRAINT market_rule_sets_scope_check CHECK (
    scope IN (
      'HOSE', 'HNX', 'UPCOM', 'CW', 'VN30F', 'FEES', 'MATCHING', 'CORPORATE',
      'US', 'US_FEES', 'CORPORATE_US',
      'XETRA', 'XETRA_FEES', 'LSE', 'LSE_FEES', 'PARIS', 'PARIS_FEES', 'TSE', 'TSE_FEES',
      'CORPORATE_INTL'
    )
  );

INSERT INTO market_rule_sets (scope, effective_from, params) VALUES
  (
    'XETRA',
    '2000-01-01',
    '{"lotSize":1,"tickSizes":[{"minPrice":1,"tick":1}],"settlementDays":2,"mktHoldBps":500,"mktSlippageBps":10,"maxBarVolumeBps":1000,"priceLimits":null}'::jsonb
  ),
  (
    'XETRA_FEES',
    '2000-01-01',
    '{"buyFeeBps":10,"sellFeeBps":10,"buyTaxBps":0,"buyTaxScope":"none"}'::jsonb
  ),
  (
    'LSE',
    '2000-01-01',
    '{"lotSize":1,"tickSizes":[{"minPrice":1,"tick":1}],"settlementDays":2,"mktHoldBps":500,"mktSlippageBps":10,"maxBarVolumeBps":1000,"priceLimits":null}'::jsonb
  ),
  (
    'LSE_FEES',
    '2000-01-01',
    '{"buyFeeBps":10,"sellFeeBps":10,"buyTaxBps":50,"buyTaxScope":"all"}'::jsonb
  ),
  (
    'PARIS',
    '2000-01-01',
    '{"lotSize":1,"tickSizes":[{"minPrice":1,"tick":1}],"settlementDays":2,"mktHoldBps":500,"mktSlippageBps":10,"maxBarVolumeBps":1000,"priceLimits":null}'::jsonb
  ),
  (
    'PARIS_FEES',
    '2000-01-01',
    '{"buyFeeBps":10,"sellFeeBps":10,"buyTaxBps":40,"buyTaxScope":"ftt_flagged"}'::jsonb
  ),
  (
    'TSE',
    '2000-01-01',
    '{"lotSize":100,"tickSizes":[{"minPrice":1,"tick":10},{"minPrice":30001,"tick":50},{"minPrice":50001,"tick":100},{"minPrice":300001,"tick":500},{"minPrice":500001,"tick":1000},{"minPrice":3000001,"tick":5000},{"minPrice":5000001,"tick":10000},{"minPrice":30000001,"tick":50000},{"minPrice":50000001,"tick":100000},{"minPrice":300000001,"tick":500000},{"minPrice":500000001,"tick":1000000}],"settlementDays":2,"mktHoldBps":0,"mktSlippageBps":10,"maxBarVolumeBps":1000,"priceLimits":[{"belowRef":1000,"limit":300},{"belowRef":2000,"limit":500},{"belowRef":5000,"limit":800},{"belowRef":7000,"limit":1000},{"belowRef":10000,"limit":1500},{"belowRef":15000,"limit":3000},{"belowRef":20000,"limit":4000},{"belowRef":30000,"limit":5000},{"belowRef":50000,"limit":7000},{"belowRef":70000,"limit":10000},{"belowRef":100000,"limit":15000},{"belowRef":150000,"limit":30000},{"belowRef":200000,"limit":40000},{"belowRef":300000,"limit":50000},{"belowRef":500000,"limit":70000},{"belowRef":700000,"limit":100000},{"belowRef":1000000,"limit":150000},{"belowRef":1500000,"limit":300000},{"belowRef":2000000,"limit":400000},{"belowRef":3000000,"limit":500000},{"belowRef":5000000,"limit":700000},{"belowRef":7000000,"limit":1000000},{"belowRef":10000000,"limit":1500000},{"belowRef":15000000,"limit":3000000},{"belowRef":20000000,"limit":4000000},{"belowRef":30000000,"limit":5000000},{"belowRef":50000000,"limit":7000000},{"belowRef":70000000,"limit":10000000},{"belowRef":100000000,"limit":15000000},{"belowRef":150000000,"limit":30000000},{"belowRef":200000000,"limit":40000000},{"belowRef":300000000,"limit":50000000},{"belowRef":500000000,"limit":70000000},{"belowRef":null,"limit":100000000}]}'::jsonb
  ),
  (
    'TSE_FEES',
    '2000-01-01',
    '{"buyFeeBps":10,"sellFeeBps":10,"buyTaxBps":0,"buyTaxScope":"none"}'::jsonb
  ),
  (
    'CORPORATE_INTL',
    '2000-01-01',
    '{"cashPaymentFallbackDays":7,"primarySource":"yahoo"}'::jsonb
  );

-- migrate:down
DELETE FROM market_rule_sets
 WHERE scope IN ('XETRA', 'XETRA_FEES', 'LSE', 'LSE_FEES', 'PARIS', 'PARIS_FEES', 'TSE', 'TSE_FEES', 'CORPORATE_INTL') AND effective_from = '2000-01-01';

ALTER TABLE market_rule_sets
  DROP CONSTRAINT market_rule_sets_scope_check,
  ADD CONSTRAINT market_rule_sets_scope_check CHECK (
    scope IN (
      'HOSE', 'HNX', 'UPCOM', 'CW', 'VN30F', 'FEES', 'MATCHING', 'CORPORATE',
      'US', 'US_FEES', 'CORPORATE_US'
    )
  );
