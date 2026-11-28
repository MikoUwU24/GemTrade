-- migrate:up
CREATE TABLE market_rule_sets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope text NOT NULL CHECK (scope IN ('HOSE', 'HNX', 'UPCOM', 'CW', 'VN30F', 'FEES', 'MATCHING')),
  effective_from date NOT NULL,
  params jsonb NOT NULL,
  created_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope, effective_from)
);

INSERT INTO market_rule_sets (scope, effective_from, params) VALUES
  (
    'HOSE',
    '2000-01-01',
    '{"lotSize":100,"bandBps":700,"settlementDays":2,"tickSizes":{"stock":[{"minPrice":0,"tick":10},{"minPrice":10000,"tick":50},{"minPrice":50000,"tick":100}],"etf":[{"minPrice":0,"tick":10}]}}'::jsonb
  ),
  (
    'HNX',
    '2000-01-01',
    '{"lotSize":100,"bandBps":1000,"settlementDays":2,"tickSizes":{"stock":[{"minPrice":0,"tick":100}],"etf":[{"minPrice":0,"tick":100}]}}'::jsonb
  ),
  (
    'UPCOM',
    '2000-01-01',
    '{"lotSize":100,"bandBps":1500,"settlementDays":2,"tickSizes":{"stock":[{"minPrice":0,"tick":100}],"etf":[{"minPrice":0,"tick":100}]}}'::jsonb
  ),
  (
    'CW',
    '2000-01-01',
    '{"lotSize":100,"settlementDays":2,"tickSizes":[{"minPrice":0,"tick":10}]}'::jsonb
  ),
  (
    'FEES',
    '2000-01-01',
    '{"tradeFeeBps":15,"sellTaxBps":10}'::jsonb
  ),
  (
    'MATCHING',
    '2000-01-01',
    '{"volumeParticipationBps":1000,"marketSlippageBps":10}'::jsonb
  );

-- migrate:down
DROP TABLE market_rule_sets;
