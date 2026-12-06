-- migrate:up
CREATE TABLE saved_screens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  query jsonb NOT NULL,
  notify_on_change boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);

CREATE INDEX saved_screens_user_updated_idx ON saved_screens (user_id, updated_at DESC);

-- migrate:down
DROP TABLE saved_screens;
