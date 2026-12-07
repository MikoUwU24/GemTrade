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
      'backtest_done'
    )
  );

-- migrate:down
DELETE FROM notifications
  WHERE type = 'backtest_done';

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
      'screen_changed'
    )
  );
