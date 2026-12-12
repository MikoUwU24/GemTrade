-- migrate:up
CREATE TABLE blog_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256 text NOT NULL UNIQUE,
  mime text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 2097152),
  bytes bytea NOT NULL,
  uploaded_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE blog_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 120),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  summary text NOT NULL CHECK (length(summary) <= 300),
  body_md text NOT NULL CHECK (length(body_md) <= 100000),
  category text NOT NULL CHECK (category IN ('guide', 'knowledge', 'market_view', 'product')),
  cover_image_id uuid NULL REFERENCES blog_images(id),
  symbols text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('draft', 'scheduled', 'hidden')),
  publish_at timestamptz NULL,
  content_updated_at timestamptz NULL,
  author_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'scheduled' OR publish_at IS NOT NULL)
);
CREATE INDEX blog_posts_public_idx ON blog_posts (publish_at DESC) WHERE status = 'scheduled';
CREATE INDEX blog_posts_symbols_idx ON blog_posts USING gin (symbols);

-- migrate:down
DROP TABLE blog_posts;
DROP TABLE blog_images;
