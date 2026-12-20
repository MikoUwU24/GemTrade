-- migrate:up
-- BR-199: a season belongs to one of six markets; every non-VN season uses international accounts.
ALTER TABLE public.seasons
  DROP CONSTRAINT seasons_market_check,
  DROP CONSTRAINT seasons_account_kind_check,
  ADD CONSTRAINT seasons_market_check
    CHECK (market IN ('vn', 'us', 'xetra', 'lse', 'paris', 'tse')),
  ADD CONSTRAINT seasons_account_kind_check
    CHECK (account_kind IN ('base', 'derivatives', 'international')),
  ADD CONSTRAINT seasons_market_account_kind_check
    CHECK ((market = 'vn') = (account_kind <> 'international'));

-- migrate:down
-- Fails while a non-VN season exists: delete those seasons first.
ALTER TABLE public.seasons
  DROP CONSTRAINT seasons_market_account_kind_check,
  DROP CONSTRAINT seasons_account_kind_check,
  DROP CONSTRAINT seasons_market_check,
  ADD CONSTRAINT seasons_market_check CHECK (market IN ('vn')),
  ADD CONSTRAINT seasons_account_kind_check CHECK (account_kind IN ('base', 'derivatives'));
