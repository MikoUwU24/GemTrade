# Blog, Foreign Flows, Extended Fundamentals & UI Utilities (merged spec + plan)

**Status:** Built on `feat/s14` (from `main` 1e0f36d), 2026-12-12; merged to `main` via PR #40 (merge `7be518b`, 2026-12-12, all five CI jobs green). `F-30` ✅, `F-28` ✅ (S11 PWA + S14 shortcuts, board columns, onboarding tour, `/learn`), `F-23` 🟡 (the `foreign.G1` frame is mapped from the SDK and the spike, not yet seen in a live session), `F-25` 🟡 (the Vietcap shareholder fixture is synthetic; a real `sync-financials` run has not been compared). Verify against `apps/api/src/{blog,fundamentals,seo,settings}/`, `apps/api/src/market/{foreign-routes,foreign-queries,trades-routes}.ts`, `data/src/gemtrade_data/realtime/{dnse_foreign,foreign_store,foreign_poller,processor,universe,dnse_stream}.py`, `data/src/gemtrade_data/jobs/{foreign_flows,financials_sync}.py`, `apps/web/src/{shortcuts,onboarding,foreign,fundamentals}/` and `apps/web/src/pages/{blog,admin/blog,learn,board,symbol/tabs}/` before relying on it.

**Drift since first write:** 2026-12-20: users write posts too, in a separate "Cộng đồng" tab with likes and comments (`BR-155` rewritten, `BR-207…214`); see [`community-blog.md`](community-blog.md). `slugify` moved to `@gemtrade/contracts`.

**Source files merged:**
- `docs/superpowers/specs/2026-12-12-s14-blog-foreign-fundamentals-design.md` (rulings R1–R10, RED proofs RF1–RF12)
- `docs/superpowers/plans/2026-12-12-s14-blog-foreign-fundamentals.md` (Tasks 1–20, Parts A–D)
- `docs/superpowers/notes/s14-sources-spike.md` (committed in 30e2129)
- Tasks 1–7 were executed by Codex; the Part B review fixes and Tasks 8–20 by Claude.

## Scope & Goal

1. **Blog (`F-30`, `BR-155…159`):** admin-only Markdown posts in four categories (guide, knowledge, market view, product) with a server preview, cover and inline images, draft → scheduled → published → hidden, related posts on the symbol page, and SEO pages for `/blog` and `/blog/<slug>`.
2. **Foreign flows and time & sales (`F-23`, `BR-125…127`):** today's foreign buy/sell per symbol (HOSE from the DNSE stream, HNX/UPCoM from a REST poll), a nightly daily history, a board column, a symbol tab with a 30-session chart, top net buy/sell on `/market`, and a time & sales tape for the current and previous session.
3. **Extended fundamentals (`F-25`, `BR-130`, `BR-131`):** multi-period statements (5 years / 20 quarters), industry peers with medians only when ≥ 5 peers have data, major shareholders and dividend history, each block labelled with period and source.
4. **The rest of `F-28`:** single-key shortcuts, board column show/hide/reorder saved per account, a five-step onboarding tour and the `/learn` rules page.

## Decisions locked

| # | Ruling | Status |
|---|---|---|
| R1 | One spec, one plan, one branch `feat/s14`, one PR. | Followed; four Part reviews + final review |
| R2 | Spikes before planning: DNSE `/price/{symbol}/foreign-trading` + channel `foreign.G1`; Vietcap `/shareholder`; dividends from `corporate_actions`. | Both features built; no conditional task |
| R3 | `foreign.G1` for HOSE only; HNX/UPCoM by REST every 15 min inside the ingestor under a dedicated budget; daily history from a nightly job. | Shipped. Full market: 1,549 trade symbols + 4 session channels + 434 HOSE stocks = 1,987 / 2,000 pairs on 10 connections; HOSE foreign streams that no longer fit move to the poller (`fit_foreign_to_capacity`, final review) so new listings cannot stop tick ingest. The poller round actually reaches each HNX/UPCoM symbol about every 66 min (1,107 symbols on 1,000 requests/hour) |
| R4 | Blog images in Postgres (`blog_images`), served with an immutable cache header. | Shipped; `docs/architecture.md` ADR-29 |
| R5 | "Published" evaluated at read time: `status = 'scheduled' AND publish_at <= now()`; no job. | Shipped (`publishedFilter` on every public path, SEO included) |
| R6 | Foreign intraday to the browser by REST `GET /market/foreign/latest`, polled every 15 s; WS frame unchanged. | Shipped |
| R7 | Time & sales in Valkey `trades:{sym}:{date}` (newest first, 500, TTL 4 days), polled every 5 s; side from the source flag, `U` shown as "—". | Shipped |
| R8 | `/learn` is a static web page; the knowledge category pins a card to it. | Shipped; numbers come from the market-rules seed |
| R9 | Markdown rendered by `marked` and sanitized by `sanitize-html` in one server function (preview, post API, SEO page). | Shipped with `marked` 18.3.0, `sanitize-html` 2.18.2, `@types/sanitize-html` 2.16.2 (MIT, pinned, ≥ 14 days old, OSV clean via api.osv.dev) |
| R10 | Cut order: onboarding tour → F-25 peers → foreign 30-session chart. | Nothing cut |

Implementation rulings (cost if wrong in brackets):

- Statement cells are signed safe integers in VND; anything else becomes `null` with a log warning, never rounded [a real fractional or oversized value shows as unavailable].
- Board column ids keep the existing sort keys; anonymous cells got `band`, `bid3…1`, `ask1…3`; `foreignNet` appended [stored layouts need a conversion if renamed].
- DNSE 400-range errors on the foreign endpoint become `SourceUnavailable`; other 404/400 answers become `SourceSymbolError` (that symbol fails, the job and poller go on; found in the final review); 401/403 stay auth errors and abort; a mismatched day/symbol is a failure, never stored. `SourceQuotaError` (subclass of `SourceUnavailable`) stops the job and the poller round [another caller wanting stop semantics must opt in].
- The nightly job spaces requests by 3.6 s (1,000/h) and commits every 200 symbols; on a quota refusal it stops `partial` with a resume hint that also covers later days [~93 min per trading day for the full market].
- Foreign frames route by channel `foreign.G1` or by the `totalBuyTradedAmount` field when `T` is unknown; foreign-only sockets never count as alive [a new payload shape needs a trading-day fixture].
- The processor groups `LPUSH`/`LTRIM`/`EXPIRE` per list in one Lua `EVAL` inside the existing MULTI before `XACK` [Redis Cluster would need key regrouping]. Index ticks are not trades.
- Shareholders: an empty list replaces the old one; a malformed snapshot or a duplicate `(owner, public_date)` keeps the old list and marks the symbol `partial`. Fixture owners are synthetic because the spike recorded only field names.
- Admin blog routes use `requireAdmin` in `onRequest`, so a guest's multi-MB upload is refused before the body is read. Parser errors are mapped to `413 BLOG_IMAGE_TOO_LARGE` / `415 BLOG_IMAGE_TYPE`; an unknown cover id is `422 BLOG_IMAGE_NOT_FOUND`.
- The browser refuses images over 2 MiB before uploading: the API answers 413 before reading the body and the dev proxy dropped the connection instead of relaying it (found by `blog.spec.ts`).
- Invalid blog cursors are `400 VALIDATION_FAILED` (public and admin). Unpublished slugs on `/page/blog/:slug` return problem+json 404, not an HTML page. Caddy routes `/blog` and `/blog/*`; `/blog/` and `/blog/a/b` get the API's 404.
- `publishAt` is accepted only with `action: schedule`; the editor refuses "Lên lịch" without a time before any write (a new post would otherwise be created as a draft and then fail). The schedule input accepts seconds.
- `/market/foreign/latest` returns only snapshots from the current VN day (keys live 4 days; found in the final review), like the history and top routes.
- `/market/foreign/top` returns both sides (buy `net > 0`, sell `net < 0`, limit per side ≤ 50); daily rows get `ts` = 15:00 VN of that date and clients label with `asOf`. History is `no-store` while today's snapshot exists, otherwise `max-age=300`.
- `/market/trades` `previous` with no earlier calendar day answers `rows: []` instead of replaying the current session. Trades and foreign routes use the wall clock, not the replay clock.
- Bank "net profit" uses `isa22` like other company types; the trend chart's top line is `isa3` (normal/securities), `isi64` (insurance), `isb38` (bank, total operating income), so bank margin is profit / operating income.
- `medianReason` is one shared flag set when any metric median is null. Dividends exclude `bonus_shares` and `status = conflict`.
- `updateUserSettingsSchema.publicPerformance` became optional and `PUT /me/settings` writes only the fields sent, so a tour or column save cannot overwrite the opt-in from a stale read; the leaderboard generation bump happens only when `publicPerformance` is sent.
- Board columns: registry `BOARD_COLUMN_META` + `rowCells`; `BoardTable` stays API-free and reports its rendered window; `BoardPage` polls foreign data for that window after it settles for 300 ms and not at all while the column is hidden. Reorder uses ↑/↓ buttons (no new dependency). Saves are debounced 500 ms and flushed on unmount; edits wait until the account's layout has loaded; guest edits stay in `localStorage` and are not uploaded on sign-in. The pinned `symbol` rule is spec §6.2 (fd73531's message cites BR-145 by mistake; corrected in f079ff2).
- Shortcuts ignore keys while typing, inside a dialog or while an `aria-modal` overlay is open, and with Ctrl/Meta/Alt. `B`/`S` navigate to `/trade?symbol=&side=` (new `side` search param, `InitialSideContext`). One page registers handlers at a time.
- Tour steps run search → board → chart → ticket → portfolio (the spec lists board first): search lives in the header, so the tour opens on the page the user is on instead of pulling a first-time user away from their start page (the BR-118 test caught the redirect). Each step navigates once.
- `/learn` reads `@gemtrade/contracts/market-rules/seed.json` (new package export, parsed by `marketRulesSeedSchema`), so the page shows the same numbers trading-core enforces.
- E2E: `createVerifiedUser` marks onboarding done through the API and the five UI-registration specs click "Bỏ qua"; the trading spec writes the `trades:` list directly because the trading stack has no processor; the blog guest check opens a fresh context per poll because the list is cached 60 s.
- Testing Library `asyncUtilTimeout` is 3 s (`src/testing-library.setup.ts`): lazy admin chunks missed the 1 s default under full parallel load.

## Architecture / File Map

- **Data plane:** `realtime/dnse_foreign.py` (mapping + one-day fetch), `realtime/foreign_store.py` (`foreign:{sym}`, newer-ts guard in Lua, TTL 4 days), `realtime/foreign_poller.py` (HNX/UPCoM CONT, 900 s), `realtime/dnse_budget.py` (`FOREIGN_HOURLY_LIMIT = 1_000`), `realtime/universe.py` (`foreign_plan`, capacity), `realtime/processor.py` (time & sales), `jobs/foreign_flows.py` + CLI `sync-foreign-flows` + Dagster asset `foreign_flows_daily`, `jobs/financials_sync.py` (shareholders). Tables `foreign_flows_daily`, `company_shareholders`.
- **API:** `blog/{routes,admin-routes,admin-posts,queries,render,images}.ts`, `seo/{page,routes}.ts` (`blog` page + `/page/blog/:slug`), `market/{foreign-routes,foreign-queries,trades-routes}.ts`, `fundamentals/{routes,queries,statement-rows,peer-median}.ts`, `settings/routes.ts`. Tables `blog_posts`, `blog_images`; `user_settings.board_columns`, `onboarding_done`.
- **Contracts:** `blog.ts`, `foreign.ts` (generated to Python), `fundamentals.ts`, `board-columns.ts`; new problem codes `BLOG_*`, `FOREIGN_TOO_MANY_SYMBOLS`, `FUNDAMENTALS_NOT_FOUND`.
- **Web:** `pages/blog/`, `pages/admin/blog/`, `pages/symbol/{RelatedPosts.tsx,tabs/}`, `pages/market/ForeignTopBlock.tsx`, `foreign/`, `fundamentals/`, `pages/board/{board-columns.ts,columns/}`, `shortcuts/`, `onboarding/`, `pages/learn/`, `lib/{vn-date,vn-time}.ts`, `api/client.ts` (`rawBody`).
- Current-state details live in `docs/srs/02-data-plane.md`, `03-realtime.md`, `04-api-and-contracts.md`, `05-accounts-watchlists.md`, `06-web.md`.

## RED proofs (RF1–RF12)

Each was proven by mutating the code, watching the named test fail, and restoring (logs under the gitignored `.superpowers/sdd/s14/`).

| RF | Claim | Mutation → failure |
|---|---|---|
| RF1 | `publish_at = now − 1 s` public, `now + 1 s` 404 and absent | `<=` → `<`: the post at exactly now disappears (`blog/routes.db.test.ts`) |
| RF2 | 2,097,152 bytes accepted, 2,097,153 → 413; PNG sent as JPEG → 415 | limit + 1 → 500 ≠ 413; no declared-type check → 201 ≠ 415 |
| RF3 | Sanitizer strips `<script>`, `onerror`, `javascript:`, foreign images | drop `exclusiveFilter` → `evil.test` image kept (`render.test.ts`) |
| RF4 | `market_view` always carries the disclaimer (API + SEO) | no disclaimer → API 500/undefined and SEO page without the text |
| RF5 | Older foreign snapshot ignored | Lua guard `false` → older snapshot accepted |
| RF6 | One VN day in epoch seconds, first DESC row | `86_400` → `to` one second too far; last row → wrong values |
| RF7 | Re-running a day leaves one row with the second values | `DO NOTHING` → original row kept |
| RF8 | Tape ≤ 500 entries with a TTL | no `LTRIM` → 520 ≠ 500; no `EXPIRE` → TTL −1 |
| RF9 | Peer median null with 4 peers, number with 5 | minimum 4 → 2.5 ≠ null |
| RF10 | Letters do nothing while typing or with modifiers | `isTyping` removed → "ignores letters while typing" fails |
| RF11 | `symbol` cannot be hidden or moved | server: hidden/moved symbol → 400 asserted; client: pinned guard removed → reducer test fails |
| RF12 | Stream plan with foreign pairs still refuses > 10 × 200 | foreign dropped from capacity → no error for 2,004 pairs |

## Numbers

- Processor with time & sales (7 × 12,000 ticks, 500 per batch, Valkey db 15): 16 symbols 8,213 → 8,025 ticks/s (−2.29 %), 1,541 symbols 5,075 → 5,069 (−0.13 %); stop threshold was −10 %.
- `sync-financials`: 4 → 5 requests per symbol (about +10 s per symbol at the 10 s pace).
- Nightly foreign job: about 93 min per trading day for ~1,541 listed stocks at 1,000 requests/hour.
- Web bundle `index`: 1,673.06 kB (gzip 521.14) → 1,724.83 kB (gzip 536.37), +51.77 kB.
- E2E: default 18/18, trading 8/8 three runs in a row, PWA 3/3, edge 10/10.

## Key Gotchas

- DNSE foreign amounts are already VND; trade prices are thousands of VND. Do not apply `PRICE_UNIT` to foreign values.
- The foreign budget is per process: the nightly job and the ingestor poller share a key only if they run in the same process; two processes on one key can exceed 1,000/h.
- Foreign data needs `--primary dnse`; with another primary it is off without a warning.
- A new verified user sees the onboarding overlay on first sign-in: E2E helpers must mark it done or click "Bỏ qua".
- The public blog list is cached 60 s, so a just-due post can appear up to a minute late for a real browser.
- `marketRulesSeedSchema` parses the seed in the browser; a seed change that breaks the schema breaks `/learn` at load.

## Deferred

- Live check of `foreign.G1` on a trading day; one-time `sync-foreign-flows --backfill-from 2026-05-01`; one real `sync-financials` run to compare shareholder fields.
- Final review minor left: `ForeignStore.write` is a blocking Valkey call inside the ingestor event loop (one local round trip per HOSE foreign frame). Each HNX/UPCoM symbol is still refreshed only about every 66 min: that is the 1,000/h budget, not a bug.
- Part B minors left: a manual same-day run before 15:30 stores a partial day, an empty calendar range is silent, duplicate shareholder rows keep the old list.
- Part C minors: no extra rate-limit tier for admin post writes; `/blog/` and deep `/blog/a/b` show the API 404.
- Part D minors left: focus management and Esc for the column panel and tour, tab `aria-controls`; `BoardTable` default column list vs the panel default (identical today); `ForeignTopBlock` plain `<a>`.

## Follow-ups done after the final review

- `sync-foreign-flows` skips a day the calendar marks as non-trading (no quota spent); the ingestor warns when `--foreign-exchanges` is set but `--primary` is not `dnse`.
- The poller waits `FOREIGN_POLL_PACE_S = 3.6` s after each request instead of bursting the hourly budget.
- "Đăng ngay" on an already published post keeps its `publish_at`; a stored `board_columns` that no longer parses reads as `null` (default) instead of a 500.
- `TrendChart` draws losses below a zero line (`fill-down`); deleting a draft asks "Xóa hẳn?" first.
- Home page block "Bài viết mới" (`HomeBlogBlock`, 3 newest posts, hidden while empty) completes business spec §17.3 / BR-119.
