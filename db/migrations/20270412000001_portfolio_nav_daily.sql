-- migrate:up
CREATE TABLE public.portfolio_nav_daily (
  account_id uuid NOT NULL REFERENCES public.paper_accounts(id) ON DELETE CASCADE,
  date date NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  cash numeric NOT NULL,
  market_value numeric NOT NULL,
  nav numeric NOT NULL,
  net_flow numeric NOT NULL,
  twr_index numeric NOT NULL,
  PRIMARY KEY (account_id, date)
);

CREATE INDEX portfolio_nav_daily_date_idx ON public.portfolio_nav_daily (date);

-- migrate:down
DROP TABLE public.portfolio_nav_daily;
