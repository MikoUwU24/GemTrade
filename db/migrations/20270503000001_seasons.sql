-- migrate:up
CREATE TABLE public.seasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  market text NOT NULL DEFAULT 'vn' CHECK (market IN ('vn')),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  account_kind text NOT NULL CHECK (account_kind IN ('base', 'derivatives')),
  initial_cash bigint NOT NULL CHECK (initial_cash > 0),
  rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz NULL,
  CHECK (ends_on > starts_on)
);

ALTER TABLE public.paper_accounts
  ADD COLUMN season_id uuid NULL REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE public.paper_accounts
  ADD CONSTRAINT paper_accounts_competition_season_check
  CHECK ((purpose = 'competition') = (season_id IS NOT NULL));

CREATE INDEX paper_accounts_season_id_idx
  ON public.paper_accounts (season_id)
  WHERE season_id IS NOT NULL;

CREATE TABLE public.season_entries (
  season_id uuid NOT NULL REFERENCES public.seasons(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  account_id uuid NOT NULL UNIQUE REFERENCES public.paper_accounts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disqualified')),
  disqualified_reason text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, user_id)
);

CREATE INDEX season_entries_user_id_idx
  ON public.season_entries (user_id);

CREATE TABLE public.season_standings (
  season_id uuid NOT NULL REFERENCES public.seasons(id) ON DELETE CASCADE,
  date date NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.paper_accounts(id) ON DELETE CASCADE,
  rank integer NULL,
  twr numeric NOT NULL,
  max_drawdown numeric NOT NULL,
  fill_count integer NOT NULL,
  symbol_count integer NOT NULL,
  eligible boolean NOT NULL,
  PRIMARY KEY (season_id, date, user_id)
);

CREATE INDEX season_standings_user_id_idx
  ON public.season_standings (user_id);

CREATE INDEX season_standings_account_id_idx
  ON public.season_standings (account_id);

-- migrate:down
DROP TABLE IF EXISTS public.season_standings;
DROP TABLE IF EXISTS public.season_entries;
DROP INDEX IF EXISTS public.paper_accounts_season_id_idx;
ALTER TABLE public.paper_accounts
  DROP CONSTRAINT IF EXISTS paper_accounts_competition_season_check,
  DROP COLUMN IF EXISTS season_id;
DROP TABLE IF EXISTS public.seasons;
