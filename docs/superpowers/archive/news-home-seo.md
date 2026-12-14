# News, Home Page & Public-page SEO (merged spec + plan)

**Status:** Built on `feat/s12` (branched from `feat/s11`), 2026-12-11; merged to `main` via PR #38 (merge `3aa52f7`, 2026-12-11, all CI jobs green). `F-22` ✅ (index contribution hidden by BR-122), `F-29` 🟡 (code covers four regions, only two `vn` sources are seeded; international sources wait for the S14 terms check, BR-166), `BR-159` 🟡 (`/blog` waits for F-30). Verify against `data/src/gemtrade_data/news/`, `apps/api/src/{news,seo}/`, `apps/api/src/market/overview.ts`, `apps/web/src/pages/{home,news,market}/` and `infra/Caddyfile` before relying on it.

**Source files merged:**
- `docs/superpowers/specs/2026-12-11-s12-news-home-seo-design.md` (rulings R1–R12, RED proofs RF1–RF10)
- `docs/superpowers/plans/2026-12-11-s12-news-home-seo.md` (Tasks 1–18)
- Mockup: https://claude.ai/artifact/7hzjBvei9vCYxAWZeTNZQc (home with news block, `/news`, symbol "Tin liên quan"; its market switcher is an F-31 preview, not built)

## Scope & Goal

1. **SEO for public pages (`BR-159`, R1):** the API serves the built `index.html` with per-page head tags and a text snapshot; Caddy routes `/`, `/news`, `/market` to it; the SPA is unchanged and replaces the snapshot on mount.
2. **News (`F-29`, `BR-150…154`, `BR-160…166`):** RSS fetch every 15 minutes into `news_items`, 24 h duplicate rule per region, VN symbol tagging with an exclusion list, 90-day retention, per-source failure counter with an ops panel; `/news`, the home news block, "Tin liên quan" on the symbol page, a dashboard widget and `/admin/news`.
3. **Home & market overview (`F-22`, `BR-118…122`):** `/` in the §17.3 order, `/market` with the industry heatmap, 1-billion top-list threshold and volume spikes; signed-in users choose their start page.

## Decisions locked

| # | Ruling | Status |
|---|---|---|
| R1 | Server-side head injection (`GET /api/v1/page/:name`, `WEB_INDEX_HTML`), not SSR or build-time prerender. | Shipped; `technical-design.md` §5 updated |
| R2 | Initial `vn` sources: Vietstock chứng khoán, VnExpress Kinh doanh (chosen by the user 2026-12-11). | Seeded; ⚠ terms check is the owner's (BR-150) |
| R3 | RSS parsing with `feedparser`. | **Reversed**: `feedparser` pulls `feedparser-sgmllib` (PSF-2.0, outside the MIT/Apache/BSD/ISC allowlist). Stdlib `xml.etree.ElementTree` parses RSS 2.0 + Atom; any `DOCTYPE` is refused; bodies are capped at 2 MiB |
| R4 | Dedupe by URL, and by normalised title within 24 h in the same region. | Shipped (`news/store.py`) |
| R5 | Tag only `vn` items: 3-character uppercase token, VN stock/ETF in `instruments`, not in `news_tag_exclusions`. | Shipped |
| R6 | Ops alert = `job_runs` `partial` + `detail.alerting` + Grafana panel; no pager. | Shipped; `gemtrade_ro` gains SELECT on `news_sources` |
| R7 | Heatmap weight = `issue_shares × price`, grouped by `company_profiles.industry`; no profile → "Khác" sized by traded value. | Shipped |
| R8 | Volume spike from a nightly 20-session profile at 5-minute marks; live ratio ≥ k (2). | Shipped |
| R9 | Index contribution not built (no free-float). | Hidden by BR-122 |
| R10 | `user_settings.start_page` (`dashboard` default, `home`). | Shipped |
| R11 | Region tabs computed by the API (`GET /news/regions`). | Shipped |
| R12 | Commit once at the end of the sprint. | Followed |

Implementation rulings (cost if wrong in brackets):

- `GET /news/regions` counts only items of enabled sources (disabling the only source hides the tab at once).
- The `/news` source filter lists sources seen in the loaded items; there is no public sources endpoint (a source without an item on the first page is offered only after more pages load).
- Watchlist filter is the literal query string `watchlist=true`; `z.coerce.boolean` would read `"false"` as true.
- The previous 20 sessions of the volume profile are the 20 latest VN days with `ohlcv_1m` bars (within 60 days); `trading_calendar` lists only non-trading days (a partial-outage day still counts).
- `profile(mark)` is the average cumulative volume through the end of the 5-minute bucket; the live volume is mid-bucket (spikes are flagged up to 5 minutes late).
- Market snapshot (`/market`) has no numbers: quotes live in Valkey and change every second (crawlers see headings only).
- Every HTML insertion uses `escapeHtml`, and `String.replace` uses function replacers so `$&` / `$1` in a headline stay literal (found by the RF5 RED run).
- The home page "chỉ số chính" block is the header `IndexStrip` (VN-Index, VN30, HNX-Index, UPCoM-Index) shown above every page.
- `IndexRoute` passes `isGuest` to `HomePage`: a second `useMe` observer refetched a failed `/auth/me` on every mount and looped between the skeleton and the page (found when the SymbolSearch tests hung; the same loop would hit production when `/auth/me` errors).
- The news widget stores its region in `localStorage` (`gemtrade:news-widget-region`); dashboard layouts carry no per-widget settings (the choice does not follow the user across devices).
- `RelatedNews` sits full width under the chart row (headlines are long).
- `TopMoversWidget` on the dashboard applies the 1-billion threshold too (BR-121).
- Review fixes: feed titles are cut to 500 characters, link schemes are checked case-sensitively like the DB CHECK, and any `psycopg.Error` counts as a source failure (one bad entry no longer stops the job); the `/news` cursor carries `published_at::text` so items sharing a timestamp below the millisecond are not skipped; volume spikes ignore quotes from an earlier session (weekend and holiday false spikes); the item URL contract accepts only `http(s)`; feed items older than 90 days are not inserted; the volume profile includes the run date's own session.
- Known limits left: Caddy has no SPA fallback when the API is down; `WEB_INDEX_HTML` is read at start (restart the API after a web redeploy); the tag exclusion list holds only `VND`; the home page has no volume-spike tab (it is on `/market`).

## Architecture / File Map

- **DB:** `db/migrations/20270517000001_news.sql` (`news_sources` with the two seeds, `news_items`, `news_item_symbols.removed_at`, `news_tag_exclusions` seeded with `VND`), `20270517000002_market_overview.sql` (`volume_profiles`, `user_settings.start_page`).
- **Contracts:** `packages/contracts/src/news.ts`, `market-overview.ts`; `seasons.ts` (`startPage`), `dashboard.ts` (widget `news`), `market.ts` (`NEWS_CURSOR_INVALID`, `NEWS_SOURCE_NOT_FOUND`, `NEWS_TAG_NOT_FOUND`).
- **Data plane:** `data/src/gemtrade_data/news/{feeds,normalize,tagging,store}.py`; `jobs/{news_fetch,news_retention,volume_profile}.py`; CLI `news-fetch`, `news-purge`, `volume-profile`; Dagster group `news` (`news_items` every 15 min, `news_retention` 03:00) and EOD asset `volume_profiles`.
- **API:** `apps/api/src/news/{queries,routes,admin-routes}.ts`; `apps/api/src/market/{overview,overview-routes}.ts`; `apps/api/src/seo/{escape,page,routes}.ts`; `config.ts` `WEB_INDEX_HTML`; `settings/routes.ts` `startPage`.
- **Web:** `apps/web/src/news/`, `pages/news/NewsPage.tsx`, `pages/home/{HomePage,HomeNewsBlock,SignUpInvite}.tsx`, `pages/market/MarketPage.tsx`, `market/{industry-treemap,IndustryHeatmap,use-market-overview,VolumeSpikeList}.ts(x)`, `movers.ts` (`liquidQuotes`), `pages/symbol/RelatedNews.tsx`, `pages/dashboard/widgets/NewsWidget.tsx`, `pages/admin/news/`, `pages/account/{StartPageSetting,use-user-settings}.ts(x)`, `public/og-image.png`.
- **Infra:** `infra/Caddyfile` (public routes), `infra/monitoring/grafana/dashboards/data-health.json` (failing-sources panel), `infra/monitoring/init-readonly-role.sql`.

## RED proofs (RF1–RF10)

| RF | What was broken on purpose | Failing test |
|---|---|---|
| RF1 | `WHERE NOT EXISTS` (24 h title rule) removed | `data/tests/test_news_store.py` |
| RF2 | exclusion list ignored | `data/tests/test_news_tagging.py` (`VND` tagged) |
| RF3 | one transaction for all sources, error re-raised | `data/tests/test_news_fetch.py` (2 tests) |
| RF4 | retention set to 92 days | `data/tests/test_news_retention.py` |
| RF5 | headline inserted without `escapeHtml` | `apps/api/src/seo/page.test.ts` (extra `<script>`, `$`-pattern) |
| RF6 | 7-day condition removed from regions | `apps/api/src/news/routes.db.test.ts` (`us` listed) |
| RF7 | `>=` 1 tỷ đ turned into `>` | `apps/web/src/market/movers.test.ts` |
| RF8 | profile `HAVING >= 1`; API compared against the previous mark | `data/tests/test_volume_profile.py`, `apps/api/src/market/overview.db.test.ts` |
| RF9 | watchlist filter without `requireAuth` | `apps/api/src/news/routes.db.test.ts` (200 instead of 401) |
| RF10 | symbol filter ignoring `removed_at` | `apps/api/src/news/admin-routes.db.test.ts` |

Also proven RED: region tabs with one region (`NewsPage.test.tsx`), `startPage` ignored (`IndexRoute.test.tsx`).

## Numbers

Whole-stack RAM (`pnpm ops:ram-check -- --minutes 10 --interval-seconds 15`, 2026-12-11, Docker Desktop on Windows 11). Profiles `realtime`, `batch`, `monitoring` and `edge`; the ingestor replays a synthetic 30-symbol parquet (`ZRAM01…30`, 72,000 ticks at 20 ticks/s) at ×10; api (with `WEB_INDEX_HTML`) and worker run from `dist` on the host; the web is the built `dist` behind Caddy. 32 samples, per-service maximum:

| Service | Peak |
|---|---|
| dagster-daemon | 0.59 GiB |
| dagster-webserver | 0.33 GiB |
| ingestor | 0.31 GiB |
| archiver | 0.29 GiB |
| backtest-worker | 0.16 GiB |
| processor | 0.15 GiB |
| worker (host) | 0.12 GiB |
| uptime-kuma | 0.10 GiB |
| postgres | 0.09 GiB |
| api (host) | 0.09 GiB |
| grafana | 0.07 GiB |
| mailpit | 0.05 GiB |
| prometheus | 0.03 GiB |
| valkey | 0.02 GiB |
| caddy | 0.01 GiB |
| **Peak total** | **2.38 GiB of 8.00 GiB** (S11 with one symbol: 2.26 GiB) |

Thirty symbols added about 0.12 GiB, mostly in the ingestor and archiver. It is still well below a full-market load (about 1,600 symbols); P8.6 in S18 measures that. The synthetic instruments, bars, references and quote keys were deleted afterwards and the caggs refreshed.

E2E through the proxy (`pnpm e2e:edge`): 8/8, including the BR-159 check that `/` and `/news` carry `og:title` and an escaped headline without JavaScript.

## Key Gotchas

- `WEB_INDEX_HTML` must point at the **built** `apps/web/dist/index.html`; the API refuses to start if the template has no `<title>` or no empty `<div id="root"></div>`. Without it `/page/*` answers 404 and Caddy's `/` breaks, so the edge config always sets it.
- The Python DB tests share `gemtrade_test` with the TS suites; the news tests delete their sources and instruments on teardown. A crashed run can leave rows that break TS suites: clean `news_sources` and the test instruments.
- Dagster schedules start STOPPED on a fresh instance; `news_fetch_schedule` must be turned on in the Dagster UI before news flows. Tests and CI never call the feeds.
- Replaying synthetic symbols into the dev DB writes `ohlcv_1m`; delete those rows and refresh the caggs afterwards (S11 lesson, repeated in S12's RAM run).

## Deferred

- International news sources and the region tabs they unlock (S14 terms check, BR-166); international tagging (BR-161, F-31).
- `/blog` SEO (F-30).
- Index contribution (BR-122: no free-float data).
- Market switcher on the home page (F-31 preview in the mockup only).
