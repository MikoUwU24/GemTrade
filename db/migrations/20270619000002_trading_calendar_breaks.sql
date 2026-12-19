-- migrate:up
-- F-31 (BR-177, D6): optional intraday break window (e.g. TSE lunch 11:30–12:30 JST).
ALTER TABLE trading_calendar
  ADD COLUMN break_starts_at timestamptz,
  ADD COLUMN break_ends_at timestamptz,
  ADD CONSTRAINT trading_calendar_break_check CHECK (
    (break_starts_at IS NULL AND break_ends_at IS NULL)
    OR (break_starts_at > opens_at AND break_ends_at > break_starts_at AND break_ends_at < closes_at)
  );

-- migrate:down
ALTER TABLE trading_calendar
  DROP CONSTRAINT trading_calendar_break_check,
  DROP COLUMN break_ends_at,
  DROP COLUMN break_starts_at;
