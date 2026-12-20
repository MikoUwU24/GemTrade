-- migrate:up
-- F-29, F-31: two sources per international region, disabled until the owner has checked their terms
-- (BR-150, BR-166).
INSERT INTO news_sources (id, name, region, feed_url, language, enabled) VALUES
  ('cnbc-markets', 'CNBC', 'us', 'https://www.cnbc.com/id/10001147/device/rss/rss.html', 'en', false),
  ('marketwatch-top', 'MarketWatch', 'us', 'https://feeds.content.dowjones.io/public/rss/mw_topstories', 'en', false),
  ('euronews-business', 'Euronews', 'eu', 'https://www.euronews.com/rss?level=vertical&name=business', 'en', false),
  ('ft-markets', 'Financial Times', 'eu', 'https://www.ft.com/markets?format=rss', 'en', false),
  ('nikkei-asia', 'Nikkei Asia', 'jp', 'https://asia.nikkei.com/rss/feed/nar', 'en', false),
  ('japan-times', 'The Japan Times', 'jp', 'https://www.japantimes.co.jp/feed/', 'en', false);

-- BR-161: company names that tag international news. The news job generates the rows from the
-- basket names; an admin turns a wrong one off and the job never turns it back on.
CREATE TABLE news_symbol_aliases (
  symbol text NOT NULL REFERENCES instruments(symbol) ON DELETE CASCADE,
  alias text NOT NULL CHECK (length(alias) BETWEEN 2 AND 100),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (symbol, alias)
);

-- Aliases equal to one of these words are created disabled: the word usually means something else
-- in a headline ("Dow" is the index, "3m" is three million, "Mitsubishi" is any group company).
CREATE TABLE news_alias_stopwords (
  word text PRIMARY KEY CHECK (length(word) BETWEEN 2 AND 100)
);
INSERT INTO news_alias_stopwords (word) VALUES
  ('3M'), ('Aberdeen'), ('Admiral'), ('Arm'), ('Asahi'), ('Ball'), ('Block'), ('Booking'), ('Canon'),
  ('Carnival'), ('Coherent'), ('Compass'), ('Continental'), ('Cooper'), ('Diploma'), ('Disco'),
  ('Dover'), ('Dow'), ('Everest'), ('Flex'), ('Fox'), ('Gap'), ('Hartford'), ('Kingfisher'), ('M3'),
  ('Mitsubishi'), ('Mitsui'), ('Mosaic'), ('Nasdaq'), ('News'), ('Next'), ('Orange'), ('Progressive'),
  ('Prudential'), ('Recruit'), ('Rocket'), ('Sage'), ('Sapporo'), ('SCREEN'), ('Sharp'), ('Shell'),
  ('SHIFT'), ('Smiths'), ('Southern'), ('Strategy'), ('Sumitomo'), ('Tapestry'), ('Target'),
  ('Travelers'), ('Unite'), ('Visa'), ('Waters'), ('Weir'), ('Williams');

-- migrate:down
DROP TABLE news_alias_stopwords;
DROP TABLE news_symbol_aliases;
DELETE FROM news_sources
WHERE id IN ('cnbc-markets', 'marketwatch-top', 'euronews-business', 'ft-markets', 'nikkei-asia', 'japan-times');
