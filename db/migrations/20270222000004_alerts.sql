-- migrate:up
CREATE TABLE alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol text NOT NULL REFERENCES instruments(symbol),
  timeframe text NOT NULL CHECK (timeframe IN ('1m', '1D')),
  condition jsonb NOT NULL,
  mode text NOT NULL CHECK (mode IN ('once', 'every_bar', 'once_per_day')),
  cooldown_sec integer NOT NULL CHECK (cooldown_sec >= 300),
  tick_price boolean NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'paused', 'fired', 'expired', 'instrument_inactive')
  ),
  note text NULL,
  expires_at timestamptz NOT NULL,
  last_fired_at timestamptz NULL,
  last_fired_bar_ts timestamptz NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX alerts_active_timeframe_idx ON alerts (timeframe, status) WHERE status = 'active';
CREATE INDEX alerts_user_created_idx ON alerts (user_id, created_at DESC);

CREATE TABLE alert_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alert_id uuid NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  bar_ts timestamptz NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (alert_id, bar_ts)
);

-- migrate:down
DROP TABLE alert_events;
DROP TABLE alerts;
