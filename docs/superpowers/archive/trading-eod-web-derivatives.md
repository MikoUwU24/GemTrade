# Trading EOD, Web UI, Corporate Actions, Derivatives Core & Quality Tooling — S6 (merged spec + plan)

**Status:** Shipped locally on `feat/p3-s6` (2026-11-29). Verify against `packages/trading-core/`, `packages/trading-store/`, `apps/api/src/trading/`, `apps/worker/`, `apps/web/src/trading/`, `data/src/gemtrade_data/`, `db/migrations/`, and `.github/workflows/ci.yml` before relying on it.

**Source files merged:** `docs/business-spec.md` §6–§7 (F-08, F-09, F-10, BR-30, BR-31, BR-46…52), `docs/technical-design.md` §4.4, TD-11, `docs/architecture.md` ADR-15, `docs/superpowers/plans/2026-11-28-p3-s6-trading-ui-eod-derivatives.md`.

## Scope & Goal

- **IDs:** P3.6 (EOD HTTP jobs, corporate actions, CW expiry, delisting, ledger reconcile), P3.7 (web `/trade` UI, reset, periods), P3.8 (full-day replay integration test across real API + worker + EOD processes), P4.1 (`DerivativesPolicy`), P4.2 (`futures_positions`, 500M derivatives account, `VN30F1M` alias resolution); F-08 (✅), F-09 (✅), F-10 (🟡 — fills/orders done, MTM/risk/UI in S7); BR-30, BR-31, BR-46…BR-52.
- **Goal:** Complete the base paper-trading lifecycle end-to-end (web UI, EOD settlement/dividends/CW expiry/delisting, account reset, corporate-action dual-source sync, full-day replay verification), establish the derivatives core (500M account, margin checks, LO/MKT fills, realized P&L), and enforce CI quality gates (Stryker mutation testing, dependency-cruiser, knip, gitleaks, osv-scanner, license check, semgrep, TA-Lib cross-check).

## Decisions locked (Rulings 1–18 + execution rulings)

| Ruling | Decision | Rationale / Note |
|---|---|---|
| 1 | Corporate actions dual-source sync (`dnse_events` primary + `vnstock_events` optional secondary + manual CSV override) | Two agreeing sources → `confirmed`; primary only → `single_source` (applied); disagree → `conflict` (never applied, warning in `job_runs`); CSV → `manual` always wins. `vnstock` isolated behind `events` optional extra due to GPLv3 |
| 2 | Worker EOD HTTP server (`apps/worker/src/eod/server.ts`) on `INTERNAL_JOBS_PORT` (default 8091) | Authenticated by timing-safe `INTERNAL_JOBS_TOKEN` (min 32 chars); rejects concurrent runs of same job with `409 JOB_ALREADY_RUNNING` |
| 3 | Cash dividend taxed 5% (`floor` / half-up integer VND) on `payment_date` for `ex_date - 1` EOD holdings; missing `payment_date` defaults to `ex_date + 15` trading days | Uses `record_snapshot` / `position_snapshots` at `ex_date - 1`; idempotent per `(accountId, eventId)` |
| 4 | Stock dividend / bonus credited on `ex_date` as `sec.pending` available after 20 trading days (`ex_date + 20`) | `avg_cost` diluted cleanly by `(oldQty * oldAvgCost) / newQty` rounded half-up |
| 5 | CW expiry (BR-49): 5-day average close of underlying before `maturity_date`; `(avg - exercise) / ratio * qty` minus 10 bps sell tax | Missing underlying close → `missingPrices` reported, no payout; past `last_trading_date` rejects new orders |
| 6 | Delisting (BR-50): `expire-instruments` expires open orders and releases holds; portfolio freezes position at `lastClose` | Selling a `delisted` position is rejected (`ORDER_INSTRUMENT_NOT_TRADABLE`) |
| 7 | Account reset (BR-31): `POST /accounts/:accountId/reset` closes current period (`status = 'closed'`), cancels open orders, creates `periodNo + 1` with `BASE_INITIAL_CASH`, sets `reset_available_at = now + 7 days` | Enforced with `429 ACCOUNT_RESET_TOO_SOON` inside 7 days; old periods remain read-only |
| 8 | Derivatives account (500M VND) created alongside base account in `ensureUserAccounts`; `futures_positions` tracks `net_qty` and `avg_entry_price` | Only `LO`/`MKT`, `lotSize = 1`, `multiplier = 100_000`, `17%` initial margin, `20_000` VND/contract fee, `5 bps` tax |
| 9–11 | `GET /instruments/:symbol/trading-info` returns session phase, limits, tick table, fees, lot size, and resolved `contractSymbol` | Single endpoint powers client-side validation & fee/margin estimation in `OrderForm` |
| 12 | `VN30F1M` alias resolution at order placement (`resolveOrderSymbol`) | Stores resolved contract in `orders.symbol` and `"VN30F1M"` in `orders.requested_symbol`; retry with same `clientOrderId` after contract roll → `409 ORDER_IDEMPOTENCY_KEY_REUSED` |
| 13 | Client-side order ticket validation + sticky `clientOrderId` (`nextClientOrderId`) | Reuses `clientOrderId` across network retries; regenerates on any ticket field edit or after success |
| 14 | `TradingInfo` / `OrderBook` / `PortfolioPanel` live updates via `useOrderEvents(me.id)` on `user:{id}` `order_changed` | Zero manual reload needed when worker fills or expires an order |
| 15 | `playwright.trading.config.ts` runs isolated API (3006), Worker `matcher,eod` (8096), Vite (5176), Valkey db 13, replay date `2030-01-07` | Separated from `playwright.config.ts` via `testIgnore: /trading\.spec\.ts/` so `test:e2e` stays worker-free |
| 16 | Derivatives tab on `/trade` shows orders + S7 placeholder (`Danh mục phái sinh và ký quỹ: sắp có (S7)`) | Portfolio/margin panel and MTM/risk alerts deferred to S7 (`P4.3`–`P4.5`) |
| 17 | Execution ruling: `Portfolio.tsx` renamed to `PortfolioPanel.tsx` | Avoids macOS case-insensitive FS collision with `portfolio.ts` in TypeScript (`TS1149`/`TS1261`) |
| 18 | Quality gates: Stryker (`break: 73`, `76.25%` achieved), depcruise (no IO in `trading-core`), knip baseline (81 existing entries), gitleaks pre-commit, OSV scanner (with `qs >= 6.16.1` override & 5 dev/major-pinned waivers until 2027-02-20), license check, semgrep, TA-Lib cross-check | TA-Lib cross-check (`0.8.3.post1`) matches all 8 indicators ≤ 1e-6; convention differences documented in `docs/superpowers/notes/p3-talib-crosscheck.md` |

## Architecture / File map

- **Migrations:** `db/migrations/20270201000001_market_rule_scopes_s6.sql`, `db/migrations/20270201000002_ledger_s6.sql`, `db/migrations/20270201000003_corporate_actions.sql`, `db/migrations/20270201000004_futures_trading.sql`.
- **Contracts & Core:** `packages/contracts/src/trading.ts`, `packages/contracts/src/market-rules.ts`, `packages/trading-core/src/derivatives-policy.ts`, `packages/trading-core/src/corporate-actions.ts`, `packages/trading-core/src/warrant-expiry.ts`, `packages/trading-core/src/futures.ts`, `packages/trading-core/stryker.config.mjs`.
- **Store:** `packages/trading-store/src/corporate-actions.ts`, `packages/trading-store/src/warrant-expiry.ts`, `packages/trading-store/src/accounts.ts`, `packages/trading-store/src/futures.ts`, `packages/trading-store/src/reconcile.ts`.
- **API & Worker:** `apps/api/src/trading/routes.ts`, `apps/api/src/trading/place-order.ts`, `apps/api/src/trading/cancel-order.ts`, `apps/api/src/trading/reset-account.ts`, `apps/api/src/trading/trading-info.ts`, `apps/worker/src/eod/server.ts`, `apps/worker/src/eod/jobs.ts`, `apps/worker/src/integration/processes.ts`.
- **Data & Dagster:** `data/src/gemtrade_data/adapters/dnse_events.py`, `data/src/gemtrade_data/adapters/vnstock_events.py`, `data/src/gemtrade_data/adapters/corporate_events.py`, `data/src/gemtrade_data/jobs/corporate_actions_sync.py`, `data/src/gemtrade_data/jobs/corporate_actions_postcheck.py`, `data/src/gemtrade_data/jobs/corporate_actions.py`, `data/src/gemtrade_data/orchestration/assets.py`.
- **Web:** `apps/web/src/trading/TradePage.tsx`, `apps/web/src/trading/OrderForm.tsx`, `apps/web/src/trading/OrderBook.tsx`, `apps/web/src/trading/PortfolioPanel.tsx`, `apps/web/src/trading/ResetAccountDialog.tsx`, `apps/web/src/trading/PeriodSelect.tsx`, `apps/web/e2e/trading.spec.ts`, `apps/web/playwright.trading.config.ts`.
- **Quality:** `.dependency-cruiser.cjs`, `knip.json`, `knip-baseline.json`, `scripts/knip-check.mjs`, `scripts/check-licenses.mjs`, `.gitleaks.toml`, `.husky/pre-commit`, `.semgrepignore`, `osv-scanner.toml`, `license-exceptions.json`, `.github/workflows/ci.yml`, `.github/workflows/mutation.yml`.

## Key gotchas & Measurements

- **P3.8 full-day replay (`apps/worker/src/integration/replay-day-api.db.test.ts`):** FPT replay on `2030-01-07`: buy LO 100 @ 44,500 fills on bar with fee `6,675`, T+2 blocks immediate sell, `settle-t2` on D+2 unlocks shares, sell 100 @ 46,000 + cash dividend yields final cash `1,000,231,825` VND with `reconcileAccount` passing.
- **Derivatives demo numbers (`AT-S6-13`):** 1 VN30F contract @ `1.300,0` → `initialMargin = 22,100,000` VND, `marginAvailable = 477,900,000` VND; 23 contracts → `422 ORDER_MARGIN_INSUFFICIENT`; round-trip buy 1 @ `1.300,0` + sell 1 @ `1.310,0` → realized P&L `+1,000,000` VND, cash `500,937,815` VND.
- **Stryker mutation score:** `76.25%` (`break: 73`) on `packages/trading-core/src`.
- **Open items:** Live corporate-action sync (`@pytest.mark.live`) and live Dagster → worker call not run in worktree (no `infra/.env` secrets); S7 owns `P4.3` (`riskCheck` 80%/90%), `P4.4` (daily MTM + futures expiry), `P4.5` (derivatives portfolio/margin UI).
