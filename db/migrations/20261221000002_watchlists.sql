-- migrate:up
CREATE TABLE watchlists (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX watchlists_user_id_idx ON watchlists (user_id);

CREATE TABLE watchlist_items (
  watchlist_id  uuid NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  symbol        text NOT NULL REFERENCES instruments(symbol),
  position      integer NOT NULL,
  PRIMARY KEY (watchlist_id, symbol)
);

-- migrate:down
DROP TABLE watchlist_items;
DROP TABLE watchlists;
