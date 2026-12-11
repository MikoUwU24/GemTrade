-- migrate:up
-- F-29: news from public RSS feeds (BR-150…154, BR-160…166).
-- Sources are configuration: admins enable or disable them (BR-150); each source has exactly one
-- region (BR-160). consecutive_failures drives the ops alert at 4 failures (BR-166).
CREATE TABLE news_sources (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{3,64}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  region text NOT NULL CHECK (region IN ('vn', 'us', 'eu', 'jp')),
  feed_url text NOT NULL UNIQUE CHECK (feed_url ~ '^https://'),
  language text NOT NULL CHECK (language IN ('vi', 'en', 'ja', 'de', 'fr')),
  enabled boolean NOT NULL DEFAULT true,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_fetched_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row per article: url is globally unique; title_key + region drives the 24 h duplicate rule (BR-151).
CREATE TABLE news_items (
  id bigserial PRIMARY KEY,
  source_id text NOT NULL REFERENCES news_sources(id) ON DELETE CASCADE,
  region text NOT NULL CHECK (region IN ('vn', 'us', 'eu', 'jp')),
  url text NOT NULL UNIQUE CHECK (url ~ '^https?://'),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 600),
  title_key text NOT NULL,
  language text NOT NULL CHECK (language IN ('vi', 'en', 'ja', 'de', 'fr')),
  published_at timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL
);
CREATE INDEX news_items_region_published_idx ON news_items (region, published_at DESC, id DESC);
CREATE INDEX news_items_region_title_idx ON news_items (region, title_key, published_at);

-- Automatic tags (BR-153); an admin removal keeps the row with removed_at so a refetch never re-adds it.
CREATE TABLE news_item_symbols (
  news_id bigint NOT NULL REFERENCES news_items(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  removed_at timestamptz,
  PRIMARY KEY (news_id, symbol)
);
CREATE INDEX news_item_symbols_symbol_idx ON news_item_symbols (symbol, news_id) WHERE removed_at IS NULL;

-- Tickers that collide with common words in headlines are never tagged (BR-153).
CREATE TABLE news_tag_exclusions (
  word text PRIMARY KEY CHECK (word ~ '^[A-Z0-9]{3}$'),
  note text
);

INSERT INTO news_tag_exclusions (word, note) VALUES
  ('VND', 'Đơn vị tiền tệ, trùng mã VNDirect');

-- R2 (S12): the two initial VN sources chosen on 2026-12-11; terms check is the owner's (⚠ BR-150).
INSERT INTO news_sources (id, name, region, feed_url, language) VALUES
  ('vietstock-chung-khoan', 'Vietstock', 'vn', 'https://vietstock.vn/144/chung-khoan.rss', 'vi'),
  ('vnexpress-kinh-doanh', 'VnExpress', 'vn', 'https://vnexpress.net/rss/kinh-doanh.rss', 'vi');

-- migrate:down
DROP TABLE news_tag_exclusions;
DROP TABLE news_item_symbols;
DROP TABLE news_items;
DROP TABLE news_sources;
