-- migrate:up
-- F-22 volume spike (S12 R8): average cumulative session volume of the previous 20 sessions at each
-- 5-minute mark (minutes since 09:00 VN), recomputed nightly as a whole.
CREATE TABLE volume_profiles (
  symbol text NOT NULL,
  minute_of_session smallint NOT NULL CHECK (minute_of_session BETWEEN 0 AND 400),
  avg_cum_volume bigint NOT NULL CHECK (avg_cum_volume >= 0),
  sessions smallint NOT NULL CHECK (sessions > 0),
  computed_for date NOT NULL,
  PRIMARY KEY (symbol, minute_of_session)
);

-- BR-118: a signed-in user picks the page `/` opens (dashboard by default).
ALTER TABLE public.user_settings
  ADD COLUMN start_page text NOT NULL DEFAULT 'dashboard' CHECK (start_page IN ('dashboard', 'home'));

-- migrate:down
ALTER TABLE public.user_settings DROP COLUMN start_page;
DROP TABLE volume_profiles;
