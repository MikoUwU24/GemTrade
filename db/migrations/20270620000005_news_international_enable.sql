-- migrate:up
-- BR-150, BR-166: the owner approved the six international sources on 2026-12-20; all six feeds answered that day.
UPDATE news_sources SET enabled = true
WHERE id IN ('cnbc-markets', 'marketwatch-top', 'euronews-business', 'ft-markets', 'nikkei-asia', 'japan-times');

-- migrate:down
UPDATE news_sources SET enabled = false
WHERE id IN ('cnbc-markets', 'marketwatch-top', 'euronews-business', 'ft-markets', 'nikkei-asia', 'japan-times');
