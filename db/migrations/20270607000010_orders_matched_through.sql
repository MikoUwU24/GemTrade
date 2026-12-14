-- migrate:up
-- I4 (F-31, BR-182, BR-185): end of the last US bar an order was matched against, from either the
-- 1m (IEX) or 15m (SIP) stream. A bar is considered only if it starts at or after this instant, so a
-- symbol switching streams mid-session never counts a window twice. NULL until the first bar.
ALTER TABLE orders ADD COLUMN matched_through timestamptz NULL;

-- migrate:down
ALTER TABLE orders DROP COLUMN matched_through;
