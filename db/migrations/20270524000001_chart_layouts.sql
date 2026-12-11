-- migrate:up
CREATE TABLE chart_layouts (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol text NOT NULL REFERENCES instruments(symbol),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  layout jsonb NOT NULL,
  drawing_count integer NOT NULL CHECK (drawing_count BETWEEN 0 AND 200),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, symbol)
);

CREATE INDEX chart_layouts_with_drawings ON chart_layouts (user_id) WHERE drawing_count > 0;

-- migrate:down
DROP TABLE chart_layouts;
