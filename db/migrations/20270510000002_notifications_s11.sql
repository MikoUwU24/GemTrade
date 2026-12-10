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
      'email_limit_reached',
      'screen_changed',
      'backtest_done',
      'conditional_triggered',
      'conditional_rejected',
      'calendar_event'
    )
  );

ALTER TABLE notification_preferences
  DROP CONSTRAINT notification_preferences_category_check,
  ADD CONSTRAINT notification_preferences_category_check CHECK (
    category IN ('alerts', 'orders', 'margin', 'expiry', 'system', 'calendar')
  );

-- migrate:down
DELETE FROM notification_preferences
  WHERE category = 'calendar';

ALTER TABLE notification_preferences
  DROP CONSTRAINT notification_preferences_category_check,
  ADD CONSTRAINT notification_preferences_category_check CHECK (
    category IN ('alerts', 'orders', 'margin', 'expiry', 'system')
  );

DELETE FROM notifications
  WHERE type IN ('conditional_triggered', 'conditional_rejected', 'calendar_event');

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
      'email_limit_reached',
      'screen_changed',
      'backtest_done'
    )
  );
