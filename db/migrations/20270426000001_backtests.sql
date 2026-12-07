-- migrate:up
CREATE TABLE public.backtest_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  spec jsonb NOT NULL,
  resolved_symbols text[] NOT NULL,
  warnings text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'done', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  error text
);

CREATE INDEX backtest_runs_status_created_idx
  ON public.backtest_runs (status, created_at);

CREATE INDEX backtest_runs_user_created_idx
  ON public.backtest_runs (user_id, created_at DESC);

CREATE TABLE public.backtest_results (
  run_id uuid PRIMARY KEY REFERENCES public.backtest_runs(id) ON DELETE CASCADE,
  equity jsonb NOT NULL,
  trades jsonb NOT NULL,
  metrics jsonb NOT NULL
);

-- migrate:down
DROP TABLE IF EXISTS public.backtest_results;
DROP TABLE IF EXISTS public.backtest_runs;
