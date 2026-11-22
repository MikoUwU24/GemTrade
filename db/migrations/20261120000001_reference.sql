-- migrate:up
CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE instruments (
  symbol        text PRIMARY KEY,
  exchange      text NOT NULL CHECK (exchange IN ('HOSE','HNX','UPCOM','INDEX')),
  name          text,
  kind          text NOT NULL CHECK (kind IN ('stock','etf','cw','future','index')),
  price_scale   smallint NOT NULL CHECK (price_scale BETWEEN 0 AND 8),
  status        text NOT NULL DEFAULT 'listed' CHECK (status IN ('listed','suspended','delisted','expired')),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cw_details (
  symbol             text PRIMARY KEY REFERENCES instruments(symbol),
  underlying         text NOT NULL REFERENCES instruments(symbol),
  issuer             text NOT NULL,
  exercise_price     bigint NOT NULL CHECK (exercise_price > 0),
  conversion_ratio   numeric(12,4) NOT NULL CHECK (conversion_ratio > 0),
  maturity_date      date NOT NULL,
  last_trading_date  date NOT NULL
);

CREATE TABLE future_details (
  symbol             text PRIMARY KEY REFERENCES instruments(symbol),
  underlying_index   text NOT NULL REFERENCES instruments(symbol),
  contract_month     date NOT NULL,
  last_trading_date  date NOT NULL,
  multiplier         integer NOT NULL CHECK (multiplier > 0)
);

CREATE TABLE trading_calendar (
  date            date PRIMARY KEY,
  is_trading_day  boolean NOT NULL,
  source          text NOT NULL
);

CREATE TABLE job_runs (
  id           bigserial PRIMARY KEY,
  job          text NOT NULL,
  partition    text NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  status       text NOT NULL CHECK (status IN ('running','success','partial','failed')),
  rows         bigint,
  detail       jsonb,
  error        text
);
CREATE INDEX job_runs_job_started_idx ON job_runs (job, started_at DESC);

-- migrate:down
DROP TABLE job_runs;
DROP TABLE trading_calendar;
DROP TABLE future_details;
DROP TABLE cw_details;
DROP TABLE instruments;
