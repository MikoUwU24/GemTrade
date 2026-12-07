# Competition & Leaderboard (merged spec + plan)

**Status:** `P7.4` backend (seasons schema & contracts, season registration & competition accounts, admin season management, nightly `season_standings` job/asset/CLI, public standings & top-10 post-season orders API, and opt-in personal leaderboard with Valkey cache — `BR-91…96` ✅ backend, `F-18` 🟡 & `F-19` 🟡 waiting for P7.5 web UI) implemented on `feat/p7-4-seasons` (2026-12-07). Verify against the files in the Architecture / File Map below before relying on this doc.

**Source files merged:**
- `docs/superpowers/plans/2026-12-07-s10-overnight.md` Part C (`P7.4`, Rulings 6–11)

## Scope & Goal

1. **Seasons & Competition Accounts (`F-18`, `BR-91`, `BR-92`, `BR-95`):** Data model (`seasons`, `season_entries`, `season_standings`, `paper_accounts.season_id`, `user_settings.public_performance`), Zod/Pydantic contracts with pure `seasonStatus`, user registration creating a dedicated competition account via the same opening-cash ledger path as personal accounts, and trading/reset guards (`SEASON_NOT_RUNNING`, `ACCOUNT_NOT_RESETTABLE`, frozen disqualified accounts).
2. **Nightly Season Standings & Public API (`F-18`, `BR-93`, `BR-94`):** Python job `compute_season_standings`, CLI `season-standings [--date]`, Dagster asset `season_standings` (depends on `portfolio_nav`), eligibility (`fill_count >= 5`, `symbol_count >= 3`, `entry.status == 'active'`), deterministic TWR / drawdown / `user_id` tie-breaking, public standings endpoint (never leaking positions, symbols, `user_id`, or email), and post-season top-10 order disclosure (`GET /seasons/:id/standings/:rank/orders`).
3. **Admin Season Management (`F-19` competition slice, `BR-91`, `BR-95`):** `requireAdmin` guard (`401`/`403 FORBIDDEN`) and `/admin/seasons*` CRUD, cancel, disqualify, and entry-listing endpoints.
4. **Opt-In Personal Leaderboard (`BR-96`):** `GET`/`PUT /me/settings` (`publicPerformance`, preserving `dashboard_layout`) and public `GET /leaderboard?range=1m|3m&kind=base|derivatives` cached in Valkey (`lb:{kind}:{range}`, 5 min TTL).

## Decisions locked

### P7.4 (Seasons, Standings & Opt-In Leaderboard — S10)

| # | Ruling | Status |
|---|---|---|
| Ruling 6 | **Data model (`seasons`, `season_entries`, `season_standings`, `paper_accounts.season_id`, `user_settings.public_performance`):** `seasons` has `market DEFAULT 'vn' CHECK (market IN ('vn'))`, `ends_on > starts_on`, `account_kind IN ('base','derivatives')`, `initial_cash > 0`, `rules jsonb DEFAULT '{}'`, `cancelled_at`. Status is derived from VN date (never stored) via pure `seasonStatus(season, todayVn)` in contracts (`upcoming`/`running`/`finished`/`cancelled`). `paper_accounts` adds `season_id` with `paper_accounts_competition_season_check` (`(purpose = 'competition') = (season_id IS NOT NULL)`). `season_entries` has `PK (season_id, user_id)` and `UNIQUE (account_id)`. `user_settings` adds `public_performance boolean NOT NULL DEFAULT false`. | Implemented (`db/migrations/20270503000001_seasons.sql`, `db/migrations/20270503000002_user_settings_public_performance.sql`, `packages/contracts/src/seasons.ts`, `packages/db/src/schema.ts`) |
| Ruling 7 | **Registration & competition trading:** `POST /seasons/:id/entries` (`requireVerifiedUser`) allowed only while `upcoming` (`409 SEASON_REGISTRATION_CLOSED` otherwise, `409 SEASON_ALREADY_JOINED` on duplicate). Creates `paper_accounts` (`purpose = 'competition'`, `season_id`) via `createCompetitionAccount` sharing `postAccountOpeningJournal` in the same transaction as `season_entries`. Orders on competition accounts outside `running` return `409 SEASON_NOT_RUNNING` (`assertSeasonRunningForOrder`); season end does not force-liquidate positions. Resetting a competition account returns `409 ACCOUNT_NOT_RESETTABLE`. Disqualified accounts are set to `status = 'frozen'` (blocked by `409 ACCOUNT_STATUS_INACTIVE`). `GET /accounts` returns competition accounts with `purpose` and `seasonId`. | Implemented (`packages/trading-store/src/accounts.ts`, `apps/api/src/seasons/{queries,routes}.ts`, `apps/api/src/trading/{account-routes,place-order,views}.ts`) |
| Ruling 8 | **Nightly standings (`BR-93`, `BR-94`):** Dagster asset `season_standings` (`EOD_GROUP`, `deps=[portfolio_nav]`) runs `compute_season_standings(conn, trading_date)` for running seasons and newly finished seasons (until a final snapshot `date >= ends_on` exists), cutting NAV/fills at `min(trading_date, ends_on)`. `twr = twr_index - 1`; `max_drawdown` computed via `compute_metrics`; `eligible = fill_count >= 5 AND symbol_count >= 3 AND entry.status == 'active'`. Eligible entries ranked by `(-twr, abs(max_drawdown), user_id)`; ineligible have `rank = NULL`. Upsert on `(season_id, date, user_id)` is idempotent. | Implemented (`data/src/gemtrade_data/jobs/season_standings.py`, `data/src/gemtrade_data/orchestration/assets.py`, `data/src/gemtrade_data/cli.py`) |
| Ruling 9 | **Public & member season API:** Public `GET /seasons`, `GET /seasons/:id`, `GET /seasons/:id/standings` (`StandingRow` has only `rank`, `nickname`, `twr`, `maxDrawdown`, `fillCount`, `eligible`; `Vary: Cookie`, `Cache-Control: public, max-age=300` for guests, `private, no-store` for authenticated viewers so `me` is never cached in shared caches), and `GET /seasons/:id/standings/:rank/orders` (only when `finished` and `1 <= rank <= TOP_PUBLIC_RANKS = 10`, else `404`). Authenticated `GET /me/seasons` returns entries with `accountId`. | Implemented (`apps/api/src/seasons/{routes,standings,queries}.ts`) |
| Ruling 10 | **Admin season management (`F-19` slice):** `requireAdmin` in `apps/api/src/auth/session.ts` (`401` guest, `403 FORBIDDEN` non-admin). Routes: `POST /admin/seasons`, `PUT /admin/seasons/:id` (`409 SEASON_LOCKED` if not `upcoming`), `POST /admin/seasons/:id/cancel` (`409 SEASON_LOCKED` if not `upcoming`), `POST /admin/seasons/:id/disqualify { userId, reason (1..300) }` (marks entry `disqualified` and freezes competition account), `GET /admin/seasons/:id/entries` (includes `email`). Default 1-month duration is a web form default (P7.5); API enforces `ends_on > starts_on`. | Implemented (`apps/api/src/auth/{queries,session}.ts`, `apps/api/src/seasons/{admin-routes,queries}.ts`) |
| Ruling 11 | **Opt-in personal leaderboard (`BR-96`):** `GET`/`PUT /me/settings { publicPerformance }` (`requireAuth` / `requireVerifiedUser`, preserving `dashboard_layout` on upsert and invalidating `ALL_LEADERBOARD_CACHE_KEYS`). Public `GET /leaderboard?range=1m|3m&kind=base|derivatives` ranks active `personal` accounts of non-deleted users with `public_performance = true`, requiring an anchor NAV row `<= startDate` (30/90 calendar days before `asOf`) and at least one row in `(startDate, asOf]`. Computes `endTwrIndex / startTwrIndex - 1` and `maxDrawdown`, caps at 100 rows, sets `Cache-Control: public, max-age=300`, and caches in Valkey for 300 s under `lb:{kind}:{range}`. | Implemented (`apps/api/src/settings/routes.ts`, `apps/api/src/leaderboard/{queries,routes}.ts`) |

## Architecture / File Map

- **Migrations & DB Schema**:
  - `db/migrations/20270503000001_seasons.sql` (`seasons`, `paper_accounts.season_id` + `paper_accounts_competition_season_check` + `paper_accounts_season_id_idx`, `season_entries`, `season_standings` + `season_standings_season_date_idx`)
  - `db/migrations/20270503000002_user_settings_public_performance.sql` (`user_settings.public_performance`)
  - `packages/db/src/schema.ts` (regenerated via `pnpm db:codegen`)
- **Contracts & Error Copy**:
  - `packages/contracts/src/seasons.ts` (`seasonStatus`, `SEASON_MIN_FILLS`, `SEASON_MIN_SYMBOLS`, `TOP_PUBLIC_RANKS`, `LEADERBOARD_RANGES`, all season/standings/leaderboard/settings schemas)
  - `packages/contracts/src/market.ts` (`FORBIDDEN`, `ACCOUNT_NOT_RESETTABLE`, `SEASON_ALREADY_JOINED`, `SEASON_REGISTRATION_CLOSED`, `SEASON_NOT_RUNNING`, `SEASON_LOCKED`), `packages/contracts/src/trading.ts` (`ACCOUNT_PURPOSES`, `accountPurposeSchema`, `accountSummarySchema.{purpose,seasonId}`), `packages/contracts/src/index.ts`
  - `apps/web/src/auth/error-messages.ts` (Vietnamese messages for the 6 new problem codes)
- **Trading Store & Trading API Guards**:
  - `packages/trading-store/src/accounts.ts` (`createCompetitionAccount`, shared `postAccountOpeningJournal`, `LockedAccount.seasonId`), `packages/trading-store/src/index.ts`
  - `apps/api/src/trading/account-routes.ts` (`409 ACCOUNT_NOT_RESETTABLE`), `apps/api/src/trading/place-order.ts` (`assertSeasonRunningForOrder` → `409 SEASON_NOT_RUNNING`), `apps/api/src/trading/views.ts` (`toAccountSummary` exposing `purpose`, `seasonId`)
- **Auth & Season / Leaderboard APIs**:
  - `apps/api/src/auth/queries.ts` (`role` in session lookup), `apps/api/src/auth/session.ts` (`SessionAuth.role`, `requireAdmin`)
  - `apps/api/src/seasons/queries.ts` (`listSeasons`, `findSeasonById`, `listMySeasons`, `joinSeason`, `createSeason`, `updateSeason`, `cancelSeason`, `disqualifySeasonEntry`, `listAdminSeasonEntries`)
  - `apps/api/src/seasons/routes.ts` (`seasonRoutes`: `/seasons`, `/seasons/:id`, `/seasons/:id/entries`, `/me/seasons`)
  - `apps/api/src/seasons/standings.ts` (`getSeasonStandings`, `getPublicStandingOrders`, `registerPublicStandingsRoutes`: `/seasons/:id/standings`, `/seasons/:id/standings/:rank/orders`)
  - `apps/api/src/seasons/admin-routes.ts` (`adminSeasonRoutes`: `/admin/seasons*`)
  - `apps/api/src/settings/routes.ts` (`settingsRoutes`: `GET`/`PUT /me/settings`)
  - `apps/api/src/leaderboard/queries.ts` (`computeLeaderboard`, `leaderboardCacheKey`, `ALL_LEADERBOARD_CACHE_KEYS`, `LEADERBOARD_CACHE_TTL_SECONDS`), `apps/api/src/leaderboard/routes.ts` (`leaderboardRoutes`: `GET /leaderboard`)
  - `apps/api/src/app.ts` (registers `settingsRoutes`, `leaderboardRoutes`, `seasonRoutes`, `adminSeasonRoutes`)
- **Data Plane (Python)**:
  - `data/src/gemtrade_data/jobs/season_standings.py` (`compute_season_standings`, `MIN_FILLS = 5`, `MIN_SYMBOLS = 3`, `_rank_key`)
  - `data/src/gemtrade_data/orchestration/assets.py` (`season_standings` asset in `EOD_GROUP`, `deps=[portfolio_nav]`, `SEASON_STANDINGS_METADATA_KEYS`)
  - `data/src/gemtrade_data/cli.py` (`season-standings [--date]`)
- **Tests**:
  - `packages/contracts/src/seasons.test.ts` (15 tests: `seasonStatus` boundaries, `endsOn <= startsOn`, strict `standingRowSchema`/`leaderboardRowSchema` stripping/rejecting extra fields)
  - `packages/trading-store/src/reset.db.test.ts`, `apps/api/src/trading/accounts.db.test.ts`
  - `apps/api/src/seasons/routes.db.test.ts` (registration, duplicate & concurrent join mutex, `SEASON_REGISTRATION_CLOSED`, `SEASON_NOT_RUNNING`, `ACCOUNT_NOT_RESETTABLE`, frozen disqualified account, `GET /me/seasons`)
  - `apps/api/src/seasons/admin-routes.db.test.ts` (`requireAdmin` 401/403, CRUD, `SEASON_LOCKED` on running/finished/cancelled, disqualify freezing account, entries with email)
  - `apps/api/src/seasons/standings.db.test.ts` (public standings privacy, `Vary: Cookie` + `Cache-Control` guest vs authed, `me` row, top-10 post-season orders 200 vs running/rank 11/cancelled 404)
  - `apps/api/src/leaderboard/routes.db.test.ts` (opt-in default false, `PUT /me/settings` preserving `dashboard_layout` & invalidating Valkey cache, 1m/3m TWR & drawdown ranking, insufficient history excluded, competition accounts excluded, Valkey `lb:{kind}:{range}` TTL & hit)
  - `data/tests/test_season_standings.py` (eligibility thresholds, disqualified excluded, TWR & drawdown tie-break, final snapshot after `ends_on`, idempotent re-run, `portfolio_nav` covering competition accounts)
  - `data/tests/test_orchestration.py` (asset registration & `load_all_definitions()` check)

## Key Gotchas

- **Concurrent registration race (`joinSeason`):** `loadJoinableSeason` acquires `pg_advisory_xact_lock(hashtextextended('season_join:<seasonId>:<userId>', 0))` before creating the competition account, and `joinSeason` also maps PostgreSQL `23505` unique violations on `season_entries(season_id, user_id)` to `SeasonAlreadyJoinedError` (`409 SEASON_ALREADY_JOINED`). Without the lock, two parallel requests would create an orphaned `paper_accounts` row before rolling back on PK conflict.
- **Preventing shared caching of personalized standings (`46383a8`):** `GET /seasons/:id/standings` returns `me` when a session cookie is present. To prevent a shared proxy/CDN from serving one user's `me` row to another viewer, the route sets `Vary: Cookie` and uses `Cache-Control: public, max-age=300` only when `request.auth === null`, switching to `private, no-store` for authenticated requests.
- **Final-day standings capture (`season_standings.py`):** `_ACTIVE_SEASONS_SQL` selects running seasons (`starts_on <= trading_date <= ends_on`) **and** finished seasons that do not yet have any `season_standings` row with `date >= ends_on` (ignoring the current `trading_date` so same-day re-runs remain idempotent). All NAV and fill queries clamp to `cutoff_date = min(trading_date, ends_on)` so post-season dates never alter final rankings.
- **Settings upsert preserves `dashboard_layout`:** `saveUserSettings` inserts `DEFAULT_DASHBOARD_LAYOUT` only on new rows and updates only `public_performance` and `updated_at` on conflict, then deletes all 4 `lb:{kind}:{range}` Valkey keys (`ALL_LEADERBOARD_CACHE_KEYS`) so opt-in/opt-out takes effect immediately.
- **Competition accounts in `portfolio_nav_daily`:** `compute_portfolio_nav` snapshots all non-closed `base`/`derivatives` accounts regardless of `purpose`, so competition accounts automatically receive daily `twr_index` rows consumed by `season_standings` while `GET /leaderboard` explicitly filters `paper_accounts.purpose = 'personal'`.
