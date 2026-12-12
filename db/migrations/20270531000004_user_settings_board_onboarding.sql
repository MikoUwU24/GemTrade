-- migrate:up
ALTER TABLE user_settings
  ADD COLUMN board_columns jsonb NULL,
  ADD COLUMN onboarding_done boolean NOT NULL DEFAULT false;

-- migrate:down
ALTER TABLE user_settings DROP COLUMN onboarding_done, DROP COLUMN board_columns;
