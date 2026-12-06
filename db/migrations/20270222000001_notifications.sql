-- migrate:up
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (
    type IN (
      'alert_fired',
      'alert_expired',
      'alert_disabled',
      'margin_warning',
      'margin_liquidation',
      'futures_settled'
    )
  ),
  payload jsonb NOT NULL,
  dedupe_key text NULL,
  created_at timestamptz NOT NULL,
  read_at timestamptz NULL,
  UNIQUE (user_id, dedupe_key)
);

CREATE INDEX notifications_user_created_idx ON notifications (user_id, created_at DESC);

-- migrate:down
DROP TABLE notifications;
