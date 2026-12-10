-- migrate:up
-- F-24 / BR-129: one row per (user, calendar event) reminder already sent, so the
-- calendar-reminders job can rerun or crash midway without notifying twice (RF10).
CREATE TABLE calendar_reminders_sent (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 200),
  trading_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_key)
);

-- migrate:down
DROP TABLE calendar_reminders_sent;
