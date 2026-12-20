# Market Pages per Exchange and Symbol Overview (merged spec + plan)

**Status:** Built on `feat/s17` (from `main` `84bb377`), 2026-12-20; merged to `main` via PR #48 (merge `eceb4c6`, 2026-12-20, all five CI jobs green). Implements the market-page part of `F-22` and `F-31` (`BR-200…206`), international news tagging (`BR-161`) and the region digest (`BR-163`). `F-31` stays 🟡: P9.3 (`BR-199`) moved to the buffer. The owner approved the six international news sources and the mover thresholds on 2026-12-20. Verify names against `apps/api/src/market/{market-page-routes,basket-snapshot,session-bars,symbol-overview}.ts`, `packages/trading-core/src/{market-stats,market-basket}.ts`, `apps/web/src/pages/market/`, `apps/web/src/pages/symbol/overview/` and `data/src/gemtrade_data/news/intl_tagging.py` before relying on this doc.

**Source files merged:**
- `docs/superpowers/specs/2026-12-20-s17-market-pages-symbol-overview-design.md` (owner rulings G1–G5, design rulings H1–H12, RED proofs RFS1–RFS10)
- `docs/superpowers/plans/2026-12-20-s17-market-pages-symbol-overview.md` (Tasks 1–14)
- Business rules: `docs/business-spec.md` (`F-22`, `F-31`, `BR-161`, `BR-163`, `BR-200…206`)

## Scope & Goal

1. One overview page per international market (US, XETRA, LSE, Euronext Paris, TSE) behind a two-level selector VN · Mỹ · EU · Nhật. The VN overview stays as it was.
2. A symbol overview on `/symbol/:symbol` with figures computed only from stored bars and corporate actions.
3. A news digest at the bottom of both, six international sources (enabled by migration `20270620000005`), and automatic symbol tags for international news.

Non-goals held: market cap, EPS and company profiles for international symbols (no source), P9.3.

## Decisions locked (final state)

| Topic | Final state |
|---|---|
| Selector and routes | `/market/us`, `/market/eu/{xetra,lse,paris}`, `/market/jp`; `/market/eu` redirects to XETRA, `/market/vn` to `/market`. An unknown exchange shows the new app-wide `NotFoundPage`. `MarketSelector` is also on `/board`, where a foreign region links to that market's `#bang-gia` block. The "Toàn cảnh" link stays; the region list is a chevron menu next to it (`MarketMenu`). |
| One snapshot per market | `loadBasketSnapshot` computes every row once; the Valkey entry `mkt:ov:*` (TTL 900 s, key carries the latest daily and 15-minute bar) serves **both** overview and board, so there is no `mkt:board:*`. Symbol overviews use `sym:ov:*`. `readThrough` recomputes from the database when Valkey is down. Freshness is read live and never cached. |
| Which session is shown (`BR-201`) | The previous session stays on the page until the first 15-minute bar of the day; then today's bars override the daily bar. The lunch break counts as in session. After the close the page goes back to the last daily bar until the nightly job stores today's. 20-day averages exclude today's partial session. |
| US realtime symbols in session | Price comes from IEX minutes; volume is `null` and traded value is scaled by `iexVolumeFactor`, because IEX sees only a slice of the volume. |
| Missing data (`BR-204`, `BR-206`) | A symbol without a bar on the shown session keeps its price but has no change, volume or value and is not ranked. A symbol without any price is in no breadth bucket, mover list or heatmap. Every missing figure is `null` and shows "—". |
| Dividend yield | `null` when no dividend was **ever** stored: that cannot be told apart from missing data. A company whose last dividend is older than 12 months shows 0%. |
| Top movers (`BR-202`) | `topMoversMinValueMinor` in each market's rule set (migration `20270620000002`); the "Giá trị lớn" list ignores the floor. Owner approved 1M USD/EUR/GBP and 100M JPY. |
| Quote currency per symbol (`BR-172`) | `CPG.L` and `IHG.L` trade in USD, `MTLN.L` in EUR. `quoteUnitsOf(symbol)` (TS) and `quote_units(symbol)` (Python), checked against one shared fixture, give currency and price divisor to every money path: holds, fills, releases, dividends, splits, NAV. Prices are stored as cents of that currency and orders use that wallet; stamp duty still applies. No price is converted. Only `tradedValueMinor` on the market page is converted to pounds, so ranking and heatmap compare like with like. |
| `MT.PA` prices | Yahoo has no usable `MT.PA` quote; `symbols.py` asks for `MT.AS`, the same Euronext order book, in EUR. |
| Heatmap (`BR-203`) | Sized by traded value, grouped by basket sector; the caption says so. |
| Basket sector | `instruments.sector` (migration `20270620000001`), filled by `seed-international` from the basket CSVs. VN symbols keep `null`; their industry comes from `company_profiles`. |
| VN symbol page | Keeps its tabs and `RelatedNews`. The overview adds performance, key stats (with P/E and P/B from the existing peers query) and trading info; peers and dividends stay in the tabs. |
| News tags (`BR-161`) | `tag_international` matches generated aliases (`alias_of`: name without share class and legal suffix), longest first, plus `EXCHANGE: TICKER`. One alias may name several symbols (Airbus in Frankfurt and Paris). Aliases that are ordinary words (`news_alias_stopwords`, 54 words) are created disabled; an admin's switch is never overwritten by the job. |
| Digest fallback | In the web (`NewsDigest`): no tagged item means the region's items with the caption "Tin khu vực"; no region item means "Chưa có nguồn tin cho khu vực này". It does not call `/news/regions`. |
| Closed market | `EuJpOrderForm` disables the submit button and says "Thị trường đóng cửa"; the API rejects such orders anyway (`ORDER_SESSION_CLOSED`), including in the Tokyo lunch break. |
| Unknown symbol | `404 INSTRUMENT_NOT_FOUND`, the existing code; unknown market `404 MARKET_NOT_FOUND`. |

## Drift since the plan

- Overview and board share one DB test file, `market-page-routes.db.test.ts`.
- Movers are three tabs instead of three lists; breadth is the non-interactive `BreadthSummary` (no drill-down).
- `market-rules/seed.json` and the rule goldens gained one additive key; no US or VN assertion changed.
- The dividend-yield rule above was changed after looking at real data (FPT showed 0,00% with no dividend stored).

- After PR #48 opened, CI failed in `chart-tools.spec.ts`: the breadcrumb pushed the chart down and the raw click coordinate fell below the 720 px viewport. The spec now clicks through the locator.
- `chart-trading.spec.ts` then exposed an app defect: the chart rescales one frame after new data, so order handles kept their old position and a drag started from the wrong price. `lightweight-surface.ts` now notifies listeners again after that frame (`F-21`, `BR-116`).

## Architecture / file map

- Calculation: `market-stats.ts` (period returns, 52-week range, trailing yield, beta), `market-basket.ts` (breadth, movers, heatmap, in-session bar). Pure, under Stryker (new modules 88.31, threshold 73).
- API: `market-page-routes.ts` (`GET /market/:market/overview`, `/market/:market/board`, `/instruments/:symbol/overview`), `basket-snapshot.ts`, `session-bars.ts`, `symbol-overview.ts`, `valkey-read-through.ts`. Contracts in `market-pages.ts`.
- Data: `news/intl_tagging.py`, `news/store.py` (`refresh_aliases`, `load_intl_vocabulary`), migration `20270620000003_news_international.sql`.
- Web: `market/MarketSelector.tsx`, `components/MarketMenu.tsx`, `pages/market/InternationalMarketPage.tsx` and its blocks, `pages/symbol/overview/`, `news/NewsDigest.tsx`, `pages/admin/news/NewsAliasPanel.tsx`.

## Tests and RED proofs

Golden tests for RFS1–RFS6, DB tests for RFS7, RFS9 and the cache, `test_news_intl_tagging.py` for RFS8, `NewsDigest.test.tsx` for RFS10. Seen RED by mutation: cache read, close check, halted-symbol check, IEX scaling, longest alias first, digest fallback. E2E `apps/web/e2e/market-pages.spec.ts` (`test:e2e:market-pages`) goes from `/market` to the LSE board to `VOD.L`. It passes on the dev DB and on an empty migrated database, and runs in CI.

## Key gotchas

- First real fetch, 2026-12-20: 8 of 8 sources answered, 195 international items, 25 symbol tags, none wrong on review. Nikkei Asia is RSS 1.0 and carries no dates, so its items take the fetch time and the first run puts 50 of them on top of the `jp` tab.
- A new LSE symbol that Yahoo does not quote in `GBp` is refused by the unit guard (`symbols_failed`). Add it to `QUOTE_CURRENCY_BY_SYMBOL` in `markets.ts`, `_QUOTE_CURRENCY_BY_SYMBOL` in `markets.py` and the shared fixture `quote-units.json`, then reseed.
- A handle of an order far outside the visible price range is drawn outside the chart, over the blocks below it (older than S17).
- An existing dev DB needs `pnpm db:migrate` (revert `db/schema.sql`) and then `seed-international` for all five markets: without the rerun every sector is empty and the heatmap and peers have no groups.
- The big price in the symbol header follows the freshness rule and stays "—" while no ingestor writes `quote:*`/`fresh:*`, even though the blocks below show the last close.
- The E2E reads the dev DB: it seeds only what is missing and removes it again.

## Not checked

- In-session pages against live Yahoo or Alpaca data; tests use stored bars.
