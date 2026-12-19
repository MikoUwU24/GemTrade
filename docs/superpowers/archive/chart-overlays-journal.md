# Chart Overlays, Drawing Tools & Trade Journal (merged spec + plan)

**Status:** Built on `feat/s13` (from `main` 3aa52f7), 2026-12-11; merged to `main` via PR #39 (merge `1e0f36d`, 2026-12-11, all five CI jobs green); amended on `feat/futures-conditional` (2026-12-15, rebased onto `main` `6e342d9` and pushed for PR on 2026-12-19) to ship futures drag-to-reprice (FR4). `F-20` ✅, `F-21` 🟡 (event markers still sit in the bar rather than on the time axis; E2E futures drag in `chart-trading.spec.ts` cut per Cut Order 1 because `e2e/support/seed.ts` has no futures contract on `REPLAY_DATE`), `F-27` ✅, `BR-116` ✅. Verify against `apps/api/src/{chart-layouts,journal,csv}/`, `apps/api/src/trading/{chart-overlay,replace-order,replace-conditional}.ts`, `packages/trading-store/src/place-futures-order.ts`, `apps/web/src/chart/`, `apps/web/src/pages/symbol/{SymbolPage.tsx,layout/,overlay/}`, `apps/web/src/pages/journal/`, `packages/trading-core/src/{liquidation,round-trips}.ts` before relying on it.

## Drift since first write

### 2026-12-15 · futures drag (FR4, `feat/futures-conditional`)

Closes the S13 futures drag deferral after moving futures placement into `@gemtrade/trading-store` (`placeFuturesOrderInTx`, commit `d412e0c`; see `conditional-orders-calendar-pwa.md` Drift for full FR1–FR4 and FRF1–FRF7).

- **Replace routes per account kind (`ac5f182`, `bb790e2`):**
  - `POST /accounts/:id/orders/:orderId/replace` (`apps/api/src/trading/replace-order.ts`):
    - `base`: cancel + `placeBaseOrderInTx` in one transaction, re-parenting active exits via `reparentConditionalOrders`.
    - `derivatives`: cancel + `prefetchAccountMarks` + `placeFuturesOrderInTx` (through `derivativesPolicy.checkOrder`) in one transaction, re-parenting active exits. A margin failure rolls back the transaction so the old order stays open (`422 ORDER_MARGIN_INSUFFICIENT`; FRF5 RED→GREEN in `apps/api/src/trading/replace.db.test.ts`). Partially filled orders stay `409 ORDER_NOT_REPLACEABLE`.
    - `international`: keeps `422 ORDER_REPLACE_UNSUPPORTED`.
  - `POST /accounts/:id/conditional-orders/:id/replace` (`apps/api/src/trading/replace-conditional.ts`): accepts `base` and `derivatives` (`assertConditionalAccount`), validating against the row's `side` and the instrument's tick table (`validateConditionalDraft`, futures ticks for `kind === "future"`). `international` keeps `422 CONDITIONAL_ACCOUNT_KIND`.
- **Overlay & web (`b8eb6b4`, `c49e88e`, `5039897`):**
  - `packages/contracts/src/chart-overlay.ts` and `apps/api/src/trading/chart-overlay.ts` set `replaceable: true` on unfilled open LOs for `base` and `derivatives`, and include `side` on `conditionalOrders[]`.
  - `SymbolPage.tsx` (`replaceableLineIds`) exposes drag handles for futures pending LOs and conditionals; `overlay-render.ts` labels buy-side conditional lines with `(mua)`; `OrderLineHandles.tsx` maps `CONDITIONAL_OCO_ORDER` errors by `side` via `conditionalSubmitErrorMessage`.
- **Cut Order 1 & `F-21` status:** the E2E futures drag case in `apps/web/e2e/chart-trading.spec.ts` was cut because `apps/web/e2e/support/seed.ts` only seeds `FPT` and `VNINDEX` on `REPLAY_DATE` (`2030-01-07`) with no futures contract or `reference_prices`. Futures drag is proven by API DB tests (`apps/api/src/trading/{replace,chart-overlay}.db.test.ts`) and web unit tests (`apps/web/src/pages/symbol/SymbolPage.test.tsx`, `apps/web/src/pages/symbol/overlay/{OrderLineHandles,overlay-render}.test.*`). `F-21` stays 🟡 because event markers still render in-bar (`inBar`) rather than on the time axis and browser E2E futures drag awaits an E2E futures seed. `BR-116` moves to ✅.

**Source files merged:**
- `docs/superpowers/specs/2026-12-11-s13-chart-trading-journal-design.md` (rulings R1–R7, RED proofs RF1–RF13)
- `docs/superpowers/plans/2026-12-11-s13-chart-trading-journal.md` (Tasks 1–20)
- Tasks 1–12 were executed by Codex; the replace-exit fix and Tasks 13–20 by Claude after review.

## Scope & Goal

1. **Trading layers on the symbol chart (`F-21`, `BR-115…117`):** the signed-in user's own cost line, pending LO lines and active conditional legs (quick cancel, drag-to-reprice with a confirmation), fill arrows of the period being viewed, corporate-action and last-trading-day markers, and the estimated liquidation price of a VN30 futures position.
2. **Drawing tools and chart settings (`F-20`, `BR-110…114`):** seven drawing tools, line/area/Heikin-Ashi chart types, up to three compared symbols in percent, and a per-symbol layout saved on the server and synced between devices.
3. **Trade journal (`F-27`, `BR-140…142`):** FIFO round trips and statistics per account period, private notes per order, and CSV export of orders, fills and ledger capped at 10 a day.

## Decisions locked

| # | Ruling | Status |
|---|---|---|
| R1 | Drawing tools from `lightweight-charts-drawing`, pinned, behind our own `DrawingLayer` port. | Shipped with 0.11.1 (MIT, no runtime deps); `docs/architecture.md` ADR-28 |
| R2 | Drawings stored in our own schema (`drawingSchema`: UUID, ISO time, real price, limited style), converted by an adapter. | Shipped (`chart/drawing-codec.ts`) |
| R3 | One layout document per (user, symbol) in `chart_layouts`, `If-Match`/`ETag` + 412, bell on `user:{id}` (BR-11 pattern). | Shipped; event `chart_layout_changed` carries `version` |
| R4 | Atomic replace routes: cancel + place in one transaction; a rejected placement rolls back and the old order stays. Only open LO orders with `filled_qty = 0`. | Shipped for base (S13) and derivatives (2026-12-15, FR4); `422 ORDER_REPLACE_UNSUPPORTED` applies to international accounts only |
| R5 | Round trips computed on read by a pure `buildRoundTrips` (FIFO per symbol) and `summarizeTrades`; shared JSON fixture run by TS and Python. | Shipped (`packages/contracts/fixtures/trade-stats/`) |
| R6 | Order F-21 → F-20 → F-27; cut F-27 CSV first if late. | Nothing cut |
| R7 | Guest layouts in `localStorage`, uploaded once on the first signed-in load when the server has none. | Shipped (`layout/layout-storage.ts`) |

Implementation rulings (cost if wrong in brackets):

- BR-112 adjustment dates use `adjustment_events.ref_date`; the table has no `ex_date` (a label may name a later date than the business event).
- Replacement fingerprints are `replace:<oldId>:<fingerprint>` so an unrelated same-price order cannot replay under the replacement key (reconciliation that expects plain terms must parse the prefix).
- Replacing a buy moves its active SL/TP exits to the new order (`reparentConditionalOrders`). Found in review: before the fix the exits pointed at the cancelled order and the EOD job cancelled them as `parent_unfilled`.
- Conditional reprice publishes `order_changed` with the conditional id; subscribers only refetch.
- Dragging an LO conditional trigger shifts its limit by the same delta (a user who wanted the limit unchanged sees it move).
- Layout writes coalesce for 500 ms and keep the server version they started from; a remote refetch never overwrites a pending local edit (an edit can be lost if the user accepts the unload warning).
- Signed layout requests send `X-Expected-User`; the API rejects a mismatch with the cookie identity, so two tabs signed in as different users cannot overwrite each other.
- `chart_layouts.symbol` is the route symbol; `instrument_symbol` (migration `20270524000003`) is the FK. `VN30F1M`/`VN30F2M` keep their own layout across rollover; the CHECK lists those two aliases by name.
- Drawings project onto the exact bar key of the timeframe being viewed and keep their original ISO anchor; the library otherwise floors a 1D midnight into the previous intraday session.
- Heikin-Ashi conversion happens only at the chart surface; indicators and the legend keep real candles (BR-114).
- Compare baselines are the first bar at or after the visible range start; indices come from the same `/bars` endpoint.
- Journal: a note belongs to an order; the trips table edits the note of the trip's opening order. Futures prices become VND through `vndPerPriceUnit`. `holdingSessions` counts weekdays not closed in `trading_calendar`.
- CSV export checks ownership before taking a slot (a 404 costs no slot). The slot key is `export:<userId>:<VN date>` with `EXPIREAT` end of VN day + 1 h. CSV escaping (`apps/api/src/csv/csv.ts`) is shared with the screener export; a leading `-` is escaped unless the cell is a number.
- Trips table is a plain sortable table, not TanStack Table (two sort keys only).
- Journal E2E seeds a filled round trip into the dev DB: a base sell must wait for T+2, so a closed trip cannot be traded in one session.

## Architecture / File Map

- **Contracts:** `packages/contracts/src/{chart-layout,chart-overlay,journal}.ts`, `ws.ts` (`chart_layout_changed`), new problem codes in `market.ts`.
- **DB:** `chart_layouts` (`drawing_count` 0–200), `order_journal_notes` (`reason`/`exit_plan` ≤ 2,000, `tag` ≤ 40); migrations `20270524000001…3`.
- **Core:** `estimateLiquidationPrice` (searches the price where margin risk reaches `marginLiquidateBps`), `buildRoundTrips`, `summarizeTrades`.
- **API:** `GET/PUT /chart-layouts/:symbol`; `GET /accounts/:id/chart-overlay?symbol=`; `POST …/orders/:orderId/replace`, `POST …/conditional-orders/:id/replace`; `GET /accounts/:id/journal`, `PUT …/orders/:orderId/note`, `GET …/exports/:file`. Route and error tables live in `docs/srs/04-api-and-contracts.md`.
- **Web:** `DrawingLayer` port with the library adapter and a fake for tests; `use-chart-layout.ts` (debounced versioned sync); `overlay/` (layers, handles, reprice dialog, markers); `ChartTypeToggle`, `ComparePicker`; `/journal` page.

## RED proofs (RF1–RF13)

| RF | Proof |
|---|---|
| RF1 | Skipped version compare: stale PUT returned 200 instead of 412 |
| RF2 | Dropped the user lock: two concurrent PUTs both got 201 instead of `[201, 422]` |
| RF3 | Raised the 422 after commit: old order became `cancelled` and its hold was released |
| RF4 | Removed the `filled_qty > 0` guard: a partly filled order was replaced (201 instead of 409) |
| RF5 | Called replace in `onDrop`: fetch spy saw a request before confirmation |
| RF6 | Returned `safe * tick`: long, short and property boundary tests failed |
| RF7 | Counted `pnl >= 0` as a win: shared fixture test failed |
| RF8 | Replaced the journal account filter: period-isolation test failed; note marker absent from `/leaderboard`, `/seasons`, `/me/seasons`, `/performance` |
| RF9 | Allowed one more export: the 11th download was not 429 |
| RF10 | Bypassed the escape: ledger `ref_id` `=cmd…` exported unescaped |
| RF11 | Passed Heikin-Ashi outputs to indicators: RSI/SMA payload equality failed |
| RF12 | Owner check bypassed: another user got 200 instead of 404; guest overlay query enabled: web test failed |
| RF13 | Removed the `chart_layout_changed` publish: the second browser context never reached 2 drawings within 2 s |

## Numbers

- Main web chunk 1,412 → 1,643 kB (gzip 439 → 512 kB) after adding the drawing library.
- `@gemtrade/trading-core` Stryker 80.37 % (break 73, unchanged); `round-trips.ts` 92.45 %, `liquidation.ts` 73.13 %.
- `pnpm e2e:edge` 9/9; default Playwright additions `chart-tools`, `journal`; trading config adds `chart-trading` (replay 09:25, between calendar 09:20 and conditional 09:30).
- RAM: not re-measured. The dev machine had 2.6 GiB free of 15.6 GiB, and S13 adds no service, container or process. Container memory during the edge run: valkey 117 MiB, postgres 65 MiB, mailpit 54 MiB, caddy 50 MiB.

## Key Gotchas

- Price-line labels are drawn on the canvas; E2E asserts through the DOM handles (`Kéo …`, `Hủy …`) and the overlay response.
- The dev DB holds 2024 FPT candles near 100,000 đ while the replay trades near 44,000 đ, so order lines sit outside the visible range; `chart-trading.spec.ts` drags pixel by pixel until the snapped price moves one tick.
- `playwright.trading.config.ts` `testMatch` is an unanchored regex, so `chart-trading.spec.ts` matches it; the default config ignores it for the same reason.
- Node 25+ defines a global `localStorage` that shadows jsdom's; `apps/web/src/jsdom-storage.setup.ts` points it back, so web tests need no `NODE_OPTIONS`.
- The trading Playwright config trusts loopback proxies (`TRUST_PROXY`) and each spec sends its own synthetic `CF-Connecting-IP` (ids 10–13): with all specs on `127.0.0.1` the per-IP `auth` tier (5 a minute) ran out once `chart-trading` added a sixth sign-up, and buckets in Valkey db 13 survive between runs.
- Package scripts must run under both `sh` and Windows `cmd`: no single-quoted args, no `cp`, no `(! grep .)`; pnpm is started through `scripts/pnpm-command.mjs`. `.gitattributes` keeps `.husky/**`, `*.sh` and `contracts:gen` output in LF.

## Follow-ups done in S13

- `ResetAccountDialog` unlocks at `resetAvailableAt` through `useUnlocked` (`apps/web/src/trading/use-unlocked.ts`); it used to compare the server time with the browser clock once at render, so a server running ahead kept the button disabled (BR-31).
- Windows: package scripts, quality gates and the Python suite run on Windows (see Key Gotchas); `pywin32` has a license exception (Windows-only dagster dependency).

## Deferred

- E2E futures drag in `apps/web/e2e/chart-trading.spec.ts` (Cut Order 1, 2026-12-15): needs a futures contract + `reference_prices` seeded on `REPLAY_DATE` in `apps/web/e2e/support/seed.ts`; API and web unit tests cover futures drag.
- Event markers on the time axis: Lightweight Charts v5 series markers have no axis position; needs an HTML overlay.
- A DB test for the futures journal price conversion.
- Full-stack RAM replay with ≥ 100 symbols (S12 retro).
