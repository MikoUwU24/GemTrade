-- migrate:up
-- BR-202: per-market liquidity floor of top movers, in wallet minor units (USD/EUR cents, pence,
-- yen). Rows equal packages/contracts/market-rules/seed.json (market-rules.db.test.ts checks it).
UPDATE market_rule_sets
SET params = params || '{"topMoversMinValueMinor": 100000000}'::jsonb
WHERE scope IN ('US', 'XETRA', 'LSE', 'PARIS', 'TSE');

-- migrate:down
UPDATE market_rule_sets
SET params = params - 'topMoversMinValueMinor'
WHERE scope IN ('US', 'XETRA', 'LSE', 'PARIS', 'TSE');
