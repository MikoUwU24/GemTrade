-- migrate:up
-- BR-05: purging a deleted user keeps finished-season standings, shown as "Người dùng đã xóa".
-- The purge job deletes the user's rows in seasons that have not finished before the user row
-- goes, so only finished-season rows reach ON DELETE SET NULL. Anonymised rows carry a NULL
-- user_id, so the old primary key becomes a unique constraint (ON CONFLICT (season_id, date,
-- user_id) in the standings job still resolves against it) and a surrogate id lets a re-rank
-- address every row, anonymised or not.
ALTER TABLE public.season_standings DROP CONSTRAINT season_standings_pkey;
ALTER TABLE public.season_standings
  ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;
ALTER TABLE public.season_standings
  ALTER COLUMN user_id DROP NOT NULL,
  ALTER COLUMN account_id DROP NOT NULL;
ALTER TABLE public.season_standings
  ADD CONSTRAINT season_standings_season_date_user_key UNIQUE (season_id, date, user_id);
ALTER TABLE public.season_standings
  DROP CONSTRAINT season_standings_user_id_fkey,
  ADD CONSTRAINT season_standings_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE public.season_standings
  DROP CONSTRAINT season_standings_account_id_fkey,
  ADD CONSTRAINT season_standings_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE SET NULL;

-- migrate:down
DELETE FROM public.season_standings WHERE user_id IS NULL OR account_id IS NULL;
ALTER TABLE public.season_standings
  DROP CONSTRAINT season_standings_account_id_fkey,
  ADD CONSTRAINT season_standings_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE CASCADE;
ALTER TABLE public.season_standings
  DROP CONSTRAINT season_standings_user_id_fkey,
  ADD CONSTRAINT season_standings_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE public.season_standings DROP CONSTRAINT season_standings_season_date_user_key;
ALTER TABLE public.season_standings DROP COLUMN id;
ALTER TABLE public.season_standings
  ALTER COLUMN user_id SET NOT NULL,
  ALTER COLUMN account_id SET NOT NULL;
ALTER TABLE public.season_standings ADD PRIMARY KEY (season_id, date, user_id);
