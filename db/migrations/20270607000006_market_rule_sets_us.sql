-- migrate:up
ALTER TABLE market_rule_sets
  DROP CONSTRAINT market_rule_sets_scope_check,
  ADD CONSTRAINT market_rule_sets_scope_check CHECK (
    scope IN (
      'HOSE', 'HNX', 'UPCOM', 'CW', 'VN30F', 'FEES', 'MATCHING', 'CORPORATE',
      'US', 'US_FEES', 'CORPORATE_US'
    )
  );

INSERT INTO market_rule_sets (scope, effective_from, params) VALUES
  (
    'US',
    '2000-01-01',
    '{"lotSize":1,"tickSizes":[{"minPrice":100,"tick":1}],"minTradablePrice":100,"settlementDays":1,"mktHoldBps":500,"mktSlippageBps":10,"maxBarVolumeBps":1000,"iexVolumeFactor":31,"initialCashUsdCents":10000000}'::jsonb
  ),
  (
    'US_FEES',
    '2000-01-01',
    '{"buyFeeBps":0,"sellFeeBps":0,"secFeeSellPerMillion":0}'::jsonb
  ),
  (
    'CORPORATE_US',
    '2000-01-01',
    '{"cashPaymentFallbackDays":7,"primarySource":"yahoo"}'::jsonb
  );

-- migrate:down
-- Note: fails if rows with US, US_FEES, or CORPORATE_US exist outside these seeded rows.
DELETE FROM market_rule_sets
 WHERE scope IN ('US', 'US_FEES', 'CORPORATE_US') AND effective_from = '2000-01-01';

ALTER TABLE market_rule_sets
  DROP CONSTRAINT market_rule_sets_scope_check,
  ADD CONSTRAINT market_rule_sets_scope_check CHECK (
    scope IN ('HOSE', 'HNX', 'UPCOM', 'CW', 'VN30F', 'FEES', 'MATCHING', 'CORPORATE')
  );
