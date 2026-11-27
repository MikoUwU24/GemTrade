# Gateway and price board — S4 (merged plan P2d)

**Status:** Code complete and reviewed on `feat/p2-s4` (2026-11-27), ready to merge with `realtime-pipeline.md` and `accounts-and-watchlists.md` (PR #6). Covers P2.6, P2.9 and P2.11 of `docs/sprint-plan.md` (S4); implements business-spec F-02, F-03 (intraday + live 1m + CW/futures info), F-04 (intraday `/bars`), F-07 / BR-11 (≤ 2 s multi-tab watchlist sync over WebSocket), BR-22 (`VN30F1M` on `/bars` and `/instruments/:symbol`), BR-23 (live forming 1m candle on web), architecture §5.7.3–§5.7.4 and ADR-12 / ADR-13.

Verify against `apps/api/src/ws/`, `apps/api/src/market/{quotes,queries,routes}.ts`, `apps/web/src/realtime/`, `apps/web/src/pages/board/`, `apps/web/src/pages/symbol/{InstrumentInfo,cw-moneyness,futures-basis,use-live-candles}.*`, `apps/web/e2e/realtime.spec.ts`, `docs/superpowers/notes/p2-ram-remeasure.md` before relying on this doc.

**Source files merged:** local plans `docs/superpowers/plans/2026-11-24-p2d-gateway-price-board.md`, `2026-11-24-s4-shared-interfaces.md`; the P2d SDD ledger and whole-branch review fix pass. Builds on `realtime-pipeline.md` (Valkey `quote:*`, `bar1m:*`, `sys:state`, `q:*`, `bar:*:1m`, `idx:*`, `sys:session`, `ohlcv_1m` + continuous aggregates) and `accounts-and-watchlists.md` (`resolveSession`, `user:{id}` bell, `invalidateWatchlists`).

## Scope

1. **Market REST additions (`apps/api/src/market/`):**
   - `GET /api/v1/bars` extended to `tf=1m|5m|15m|1h|1D|1W|1M` and optional `from` / `to` (epoch ms digits string for intraday, `YYYY-MM-DD` for daily/weekly/monthly), resolving `VN30F1M`/`VN30F2M` via `continuous_futures`, with `Cache-Control: public, max-age=86400` when `to` is strictly before today (VN trading date) and `no-store` otherwise.
   - `GET /api/v1/quotes?symbols=...|group=VN30|HOSE|HNX|UPCOM|CW|FUT|watchlist:{id}` reading Valkey `quote:{sym}` via pipeline, falling back to `reference_prices` + latest `ohlcv_1d.close` (`vol = 0`, integer band arithmetic by `kind`: index 0%, CW/future 7%, HOSE 7%, HNX 10%, UPCOM 15%), returning `{ quotes, session, priceScales }`, enforcing watchlist ownership (404 for guest/non-owner), `Cache-Control: max-age=1`.
   - `GET /api/v1/session` returning `{ phase, tradingDate, source, delayMs }` from `sys:state` and latest `quote:*` timestamp (`Cache-Control: max-age=5`).
   - `GET /api/v1/instruments/:symbol` returning instrument detail with `cw` (`cw_details`) or `future` (`future_details`) and resolving `VN30F1M` (`Cache-Control: max-age=3600`).
2. **WebSocket gateway `/ws?v=1` (`apps/api/src/ws/`):**
   - Pure core (`ws/core/`): `ClientSubscriptions` (cap 200 channels, `user:{id}` restricted to matching verified `userId`), `TokenBucket` (20 ops/s, burst 40), `FrameBatcher` (1 Hz coalescing of `q` tuples `[sym, px, chg, chgPct, vol]` and `bar` frames), `backpressureAction` (> 1 MB skips market frames while keeping `evt`/`sys`/`pong`; > 4 MB for ≥ 10 s closes `4008`), `isIdle` (60 s without client message → close `1000`), `ConnectionRegistry` (cap 5 connections per user or IP) and `ChannelReferenceCounter`.
   - IO layer (`ws/gateway.ts`, `ws/market-subscriber.ts`, `ws/snapshots.ts`): shares a single Valkey subscriber connection with channel ref-counting (`SUBSCRIBE` on `0→1`, `UNSUBSCRIBE` on `1→0`); checks `Origin === appOrigin` on upgrade (else close `1008`); buffers incoming client messages until `hello` is sent; serializes `sub`/`unsub` payloads per session and guards against close races; re-validates session every 5 minutes (and on `user:` subscribe), dropping `user:{id}` when expired while keeping market channels open; forwards `sys:session` (`session` and `source_switch`).
3. **Web realtime store & price board `/board` (`apps/web/src/realtime/`, `apps/web/src/pages/board/`):**
   - `WsClient` with channel ref-counting, 50 ms `sub`/`unsub` batching (chunked at ≤ 200 channels), 25 s `ping`, exponential backoff with ±30% jitter (`reconnectDelay`), and explicit `reconnect()` on SPA auth identity change (`useRefreshIdentity` / `useWatchlists`).
   - External `MarketStore` (`useSyncExternalStore` via `useQuote`, `useLiveBar`, `useSession`) isolating per-symbol re-renders so a `q` update only re-renders subscribed cells of that symbol.
   - `/board?group=` virtualized table (`@tanstack/react-table` + `@tanstack/react-virtual` with top/bottom spacer rows), subscribing only to visible rows ± 20 buffer (`visibleWindow`), Vietnamese stock colors (`priceColor`: purple `ceil`, cyan `floor`, yellow `ref`, green `up`, red `down`), `.flash-up`/`.flash-down` animation (`QuoteCell`), `SessionBadge` with Vietnamese phase labels and delay, and filter tabs (`VN30`, `HOSE`, `HNX`, `UPCOM`, `FUT`, `CW`, plus `watchlist:{id}` when signed in and verified).
4. **Live 1m chart, intraday timeframes & CW/Futures info (`apps/web/src/pages/symbol/`):**
   - `TimeframeToggle` with `1m, 5m, 15m, 1h, 1D, 1W, 1M`; `lightweight-surface.ts` converts numeric epoch-ms strings to `UTCTimestamp` seconds for Lightweight Charts v5 and back on crosshair move.
   - `useLiveCandles` merges live `bar:{sym}:1m` frames into 1m candles (`mergeLiveBar`), retains closed live bars across minute boundaries (`accumulateClosedBars`), recomputes client-side indicators only when a 1m bar closes (`shouldRecomputeIndicators`), and fills reconnect gaps via `GET /bars?tf=1m&from=<last_t>` (`gapFillFrom`, `mergeGapFillCandles`).
   - `InstrumentInfo` renders CW details (issuer, underlying link, conversion ratio, exercise price, maturity/last trading date, live `ITM`/`ATM`/`OTM` badge via `cwMoneyness`) and Futures details (underlying index, contract month, last trading date, multiplier, live basis in points rounded to 1 decimal via `futuresBasis` against `idx:VN30`).

## Decisions locked

| Decision | Why |
|---|---|
| Intraday `Bar.time` on wire is an epoch-ms digits string (`"1763950500000"`), converted to `UTCTimestamp` seconds at the `lightweight-surface.ts` boundary | `Bar1m` tuple index 0 is epoch ms; keeping `Candle.time` as epoch-ms string makes `mergeLiveBar` and `gapFillFrom` exact while Lightweight Charts v5 receives `UTCTimestamp` seconds. |
| `quotesResponseSchema` includes optional `priceScales: Record<string, number>` alongside `quotes` and `session` | Futures (`priceScale = 1`) and indices (`priceScale = 2`) on `/board?group=FUT` or watchlists need their scale without changing `quoteSchema` on the Valkey wire. |
| Fallback band math in `apps/api/src/market/quotes.ts` uses integer arithmetic by `kind` (`Math.floor((ref * (100 + pct)) / 100)`) | Avoids IEEE-754 float drift (e.g. `10_000 * 1.15 = 11499.999999999998`) and matches Python `price_band.py` (`index` → 0%, `cw`/`future` → 7%, else exchange band). |
| `quoteChannelFor(symbol)` routes `VNINDEX`, `VN30`, `HNX`, `UPCOM`, `HNX30` to `idx:{symbol}` and all other symbols to `q:{symbol}` | The Python processor publishes index snapshots on `idx:{code}`, not `q:{code}`. |
| `GatewayClientSession` serializes `handlePayload` per connection and `beginClose` runs `cleanup()` immediately (with a 1 s `terminate()` fallback) | Prevents `handleSub` DB/Valkey awaits from racing `handleUnsub` or socket close and leaking Valkey `SUBSCRIBE` ref-counts (Review Focus 1 & 2). |
| `WsClient.reconnect()` is triggered when the authenticated user changes (`useRefreshIdentity` / `useWatchlists`) | An SPA login does not reload the page; reconnecting upgrades the WS handshake with the new `gt_session` cookie so `user:{id}` subscriptions succeed. |
| `marketStore.applyQ` updates `lastFrameTs` without firing `sessionListeners`; `LiveSessionBadge` isolates `useSession()` | Prevents 1 Hz full-page/table re-renders on `/board`. |

## Numbers (2026-11-27)

- **RAM re-measure (`docs/superpowers/notes/p2-ram-remeasure.md`):** Compose `db` + `batch` + `realtime` (`ingestor` 255 MiB, `processor` 62 MiB, `archiver` 160 MiB) + `apps/api` (178 MiB with 20 `/board?group=HOSE` tabs) under replay ×10: **~2.4 GiB in session**, **~3.4 GiB worst-case coincident EOD peak** — well within the 8 GB VPS budget in `docs/architecture.md` §8.
- **400-row `/board` FPS (`technical-design.md` §9 #4):** **60.0 FPS** median under 1 Hz quote flashes (p95 frame 3.4 ms) and **58.7 FPS** average during continuous vertical scroll across 400 rows.
- **Playwright E2E (`apps/web/e2e/`):** 4/4 passed (`account.spec.ts`, `chart.spec.ts`, and two scenarios in `realtime.spec.ts`: two-tab `/board?group=VN30` convergence < 3 s + live 1m candle update, and two-tab watchlist sync < 2 s).

## Not done / deferred

- **Live DNSE stream field verification** remains pending the next live trading session (see `realtime-pipeline.md`).
- **Source-to-browser p95 ≤ 1.5 s latency telemetry (AT-S4-10)** is covered in local replay E2E (< 3 s assertion, 1 Hz coalescer); production histogram telemetry waits for P8 observability (Prometheus/Grafana).
- **Deferred minors from P2d review:** `isRawSubOrUnsub` does not pre-cap `ch.length` before iterating (valid channels still capped at 200 and rate-limited); `deps.redis.duplicate()` fallback in `buildApp` has no default `"error"` listener when `deps.subscriber` is omitted (`server.ts` attaches one); `readLatestQuoteTimestamp` uses `redis.keys("quote:*")` on `/session` cache misses (cached 5 s); `parseEpochMs` does not pre-reject astronomical digit strings; `useInstrument` runs fallback `/instruments?q=` while `detailQuery.data` is empty.

## Key gotchas

- `playwright.config.ts` defaults to dedicated ports `5175` (web) and `3005` (api) with `reuseExistingServer: false` so unrelated services on `5173`/`3001` never hijack E2E runs.
- In React 19 `<StrictMode>`, `RealtimeProvider` creates its self-owned `WsClient` inside `useEffect` (when no external `client`/`store` is passed) so double-render in dev does not leak an extra WebSocket connection.
- When testing components that use `useQuote` / `useLiveBar` in Vitest without a live WS server, pass `store` (or both `client` and `store`) to `<RealtimeProvider>`.
