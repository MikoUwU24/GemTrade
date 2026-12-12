-- migrate:up
ALTER TABLE trading_calendar
  ADD COLUMN market text NOT NULL DEFAULT 'vn' CHECK (market IN ('vn', 'us')),
  ADD COLUMN opens_at timestamptz NULL,
  ADD COLUMN closes_at timestamptz NULL,
  ADD CONSTRAINT trading_calendar_opens_closes_pair_check CHECK ((opens_at IS NULL) = (closes_at IS NULL)),
  ADD CONSTRAINT trading_calendar_opens_before_closes_check CHECK (opens_at IS NULL OR opens_at < closes_at);

ALTER TABLE trading_calendar
  DROP CONSTRAINT trading_calendar_pkey,
  ADD PRIMARY KEY (market, date);

-- migrate:down
-- Note: fails if non-'vn' rows or duplicate dates across markets exist.
ALTER TABLE trading_calendar
  DROP CONSTRAINT trading_calendar_pkey,
  ADD PRIMARY KEY (date);

ALTER TABLE trading_calendar
  DROP CONSTRAINT trading_calendar_opens_before_closes_check,
  DROP CONSTRAINT trading_calendar_opens_closes_pair_check,
  DROP COLUMN closes_at,
  DROP COLUMN opens_at,
  DROP COLUMN market;
