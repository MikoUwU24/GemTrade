-- migrate:up
CREATE TABLE financial_items (
  statement text NOT NULL CHECK (
    statement IN ('balance_sheet', 'income_statement', 'cash_flow', 'note')
  ),
  item_code text NOT NULL,
  title_vi text NOT NULL,
  title_en text NOT NULL,
  level smallint NOT NULL,
  parent text NULL,
  PRIMARY KEY (statement, item_code)
);

CREATE TABLE financial_statements (
  symbol text NOT NULL REFERENCES instruments(symbol),
  period_type text NOT NULL CHECK (period_type IN ('year', 'quarter')),
  fiscal_year smallint NOT NULL,
  fiscal_quarter smallint NOT NULL CHECK (fiscal_quarter BETWEEN 0 AND 4),
  statement text NOT NULL CHECK (
    statement IN ('balance_sheet', 'income_statement', 'cash_flow', 'note')
  ),
  item_code text NOT NULL,
  value numeric NOT NULL,
  public_date date NULL,
  source_updated_at timestamptz NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (period_type = 'year' AND fiscal_quarter = 0)
    OR (period_type = 'quarter' AND fiscal_quarter BETWEEN 1 AND 4)
  ),
  PRIMARY KEY (symbol, period_type, fiscal_year, fiscal_quarter, statement, item_code)
);

CREATE TABLE company_profiles (
  symbol text PRIMARY KEY REFERENCES instruments(symbol),
  company_type text NOT NULL CHECK (
    company_type IN ('normal', 'bank', 'insurance', 'securities')
  ),
  issue_shares bigint NULL,
  name_vi text NULL,
  industry text NULL,
  source text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE financial_fetch_state (
  symbol text PRIMARY KEY REFERENCES instruments(symbol),
  status text NULL CHECK (status IN ('ok', 'empty', 'failed')),
  fetched_at timestamptz NULL,
  latest_period text NULL,
  attempts integer NOT NULL DEFAULT 0,
  error text NULL
);

-- migrate:down
DROP TABLE financial_fetch_state;
DROP TABLE company_profiles;
DROP TABLE financial_statements;
DROP TABLE financial_items;
