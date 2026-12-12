-- migrate:up
CREATE TABLE company_shareholders (
  symbol text NOT NULL REFERENCES instruments(symbol),
  owner_name text NOT NULL,
  owner_code text NULL,
  position text NULL,
  quantity bigint NOT NULL CHECK (quantity >= 0),
  percentage numeric(9, 6) NOT NULL CHECK (percentage BETWEEN 0 AND 1),
  owner_type text NULL,
  public_date date NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, owner_name, public_date)
);

-- migrate:down
DROP TABLE company_shareholders;
