-- migrate:up
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'alert_fired',
      'alert_expired',
      'alert_disabled',
      'order_filled',
      'margin_warning',
      'margin_liquidation',
      'futures_settled',
      'email_limit_reached'
    )
  ),
  ADD COLUMN dispatched_at timestamptz NULL;

UPDATE notifications
  SET dispatched_at = created_at
  WHERE dispatched_at IS NULL;

CREATE INDEX notifications_undispatched_created_idx
  ON notifications (created_at)
  WHERE dispatched_at IS NULL;

-- Only rows differing from default preferences are stored.
CREATE TABLE notification_preferences (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (
    category IN ('alerts', 'orders', 'margin', 'expiry', 'system')
  ),
  channel text NOT NULL CHECK (
    channel IN ('email', 'telegram', 'push')
  ),
  enabled boolean NOT NULL,
  PRIMARY KEY (user_id, category, channel)
);

CREATE TABLE notification_settings (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  quiet_enabled boolean NOT NULL DEFAULT true,
  quiet_start time NOT NULL DEFAULT '22:00',
  quiet_end time NOT NULL DEFAULT '07:00',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (
    channel IN ('email', 'telegram', 'push')
  ),
  status text NOT NULL CHECK (
    status IN ('pending', 'sending', 'sent', 'dead', 'skipped')
  ),
  attempts integer NOT NULL DEFAULT 0,
  scheduled_at timestamptz NOT NULL,
  sent_at timestamptz NULL,
  error text NULL,
  digest_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notification_id, channel)
);

CREATE INDEX notification_deliveries_pending_scheduled_idx
  ON notification_deliveries (scheduled_at)
  WHERE status = 'pending';

CREATE TABLE telegram_links (
  code text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE telegram_chats (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  chat_id bigint NOT NULL UNIQUE,
  linked_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);

-- migrate:down
DROP TABLE push_subscriptions;
DROP TABLE telegram_chats;
DROP TABLE telegram_links;
DROP TABLE notification_deliveries;
DROP TABLE notification_settings;
DROP TABLE notification_preferences;

DROP INDEX notifications_undispatched_created_idx;

DELETE FROM notifications
  WHERE type IN ('order_filled', 'email_limit_reached');

ALTER TABLE notifications
  DROP COLUMN dispatched_at,
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'alert_fired',
      'alert_expired',
      'alert_disabled',
      'margin_warning',
      'margin_liquidation',
      'futures_settled'
    )
  );
