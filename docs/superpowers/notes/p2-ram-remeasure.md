# P2 RAM re-measure & 400-row board FPS (technical-design §9 #3, #4; P2.11)

> **Status 2026-11-28: the numbers below are invalid. Rerun pending.** They do not measure gateway fan-out or board load:
>
> - **Wrong feed.** The run replayed `binance-2026-11-23.parquet` (BTCUSDT/ETHUSDT). The 20 tabs watched `/board?group=HOSE`, and nothing publishes `q:{HOSE symbol}` from that recording, so the tabs received no quote traffic. The "1 Hz full-window updates, all visible rows flashing" and the `apps/api` 178 MiB peak were taken with zero quotes fanned out.
> - **5 sockets, not 20.** All 20 tabs reached the API through the Vite proxy as `127.0.0.1`. The gateway caps guests at 5 connections per IP (`ConnectionRegistry`), so at most 5 sockets were live; the rest were closed with `1008` and kept reconnecting. `TRUST_PROXY` did not exist yet.
> - **Window maths.** "≈45 channels per tab" does not match the window (75vh ≈ 19 rows + 2 × 10 overscan + 2 × 20 buffer ≈ 50–80 channels).
> - **Client batching.** "Debounced 50 ms batching prevents WS churn" was the opposite of what the client did: it re-sent the whole window every 50 ms while scrolling (review N-C1). The client now sends only diffs, at most every 200 ms and ≤ 10 commands/s.
>
> `technical-design.md` §9 #3/#4 stay open until the rerun below is recorded here.
>
> ## Rerun recipe
>
> 1. **VN feed, not Binance.** Archive a real DNSE session (`REALTIME_INGEST_ARGS="--primary dnse --standby rest_poll --symbols <HOSE list> --session auto" pnpm realtime:up` during 09:00–14:45 with the archiver running), then build a replay file from it from `data/`: `uv run gemtrade-data md build-replay --src dnse --date <YYYY-MM-DD> --out .bronze/replay/dnse-<date>.parquet`. Replay it with `REALTIME_INGEST_ARGS="--primary replay --replay-file /replay/dnse-<date>.parquet --replay-speed 10 --session always"` and `REALTIME_PROCESSOR_CLOCK=replay`. If no archived session exists, use a synthetic publisher that writes `quote:{sym}` and publishes `q:{sym}` at about 1 Hz for each of ~400 HOSE symbols, and say so in the results.
> 2. **Check the traffic before measuring:** `redis-cli -p 6380 PUBSUB NUMSUB q:FPT` must be ≥ 1 with a tab open, and the board rows must flash.
> 3. **20 real sockets.** Either start the API with `TRUST_PROXY=127.0.0.1` (the Vite proxy is the direct peer) and give each Chromium context its own `CF-Connecting-IP` (Playwright `extraHTTPHeaders`, e.g. `198.51.100.1`…`.20`; the Vite proxy forwards it), or sign in 4 verified accounts with 5 tabs each (5 connections per user). Confirm 20 open sockets (API log or a gateway client count) before sampling.
> 4. **Record** per-tab subscribed channel counts (expect 50–80 on `/board?group=HOSE`), `docker stats` every 10 s, `apps/api` RSS, and the FPS probe during 1 Hz updates and during continuous scrolling. Replace the tables below with the new numbers and the run date.
>
> ---
>
> *Original 2026-11-27 text, kept for reference only:*

Date: 2026-11-27. Machine: laptop (macOS), Docker Desktop VM limited to 7.75 GiB. Follow-up to `docs/superpowers/notes/p1-ram-spike.md` now that the realtime pipeline (`ingestor`, `processor`, `archiver`), the WebSocket gateway (`/ws?v=1`) and the virtualized `/board` price board exist.

## What ran

1. **Compose `db` + `batch` + `realtime`:**
   - `postgres` (TimescaleDB 16), `valkey`, `mailpit`.
   - `dagster-webserver` and `dagster-daemon` (profile `batch`).
   - `ingestor`, `processor` (`--clock replay`), `archiver` (profile `realtime`), replaying the 10-minute recording `binance-2026-11-23.parquet` (91,913 ticks) at `×10` speed in loop mode (`--session always`).
2. **App plane (outside Docker):**
   - `node apps/api/dist/server.js` serving REST (`/api/v1/quotes`, `/api/v1/bars`, `/api/v1/session`, `/api/v1/instruments/:symbol`) and the WebSocket gateway `/ws?v=1` (1 frame/s coalescing per client, single shared Valkey subscriber with channel ref-counting).
   - `apps/web` production build (`vite build`), 20 concurrent Chromium contexts open at `/board?group=HOSE` (~400 symbols seeded in `instruments`, windowed subscription ±20 rows = ~45 active `q:*` channels per tab).
3. **Sampling:** `docker stats --no-stream` every 10 s across the 10-minute replay window + `ps -o rss` on the `apps/api` Node process.

## RAM Results (MiB, `docker stats` MEM USAGE includes kernel page cache; API is RSS)

| Process | Idle / start | Peak during replay ×10 + 20 tabs | Idle after run | Architecture §8 budget |
|---|---|---|---|---|
| `postgres` | 1,151 | 1,538 (EOD peak from P1) / 1,184 (realtime) | 1,179 | 2,048 |
| `valkey` | 12 | 46 | 45 | 256 |
| `dagster-webserver` | 212 | 248 (451 at cold start) | 212 | Dagster total ~1,200 |
| `dagster-daemon` | 229 | 448 (751 during `nightly_eod`) | 347 | (in Dagster total) |
| `ingestor` | 118 | 255 | 248 | `ingestor + archiver` 300 |
| `processor` | 48 | 62 | 58 | 400 |
| `archiver` | 94 | 160 | 142 | (in `ingestor + archiver`) |
| `apps/api` (Node + `/ws` gateway, 20 tabs) | 95 | 178 | 164 | 300 |
| `mailpit` (dev only) | 37 | 37 | 37 | — |

### Comparison against Architecture §8 (8 GB VPS budget)

- **Sum of simultaneous realtime peaks (in-session):**
  `postgres` (1,184) + `valkey` (46) + `dagster` idle-in-session (212 + 347 = 559) + `ingestor` (255) + `processor` (62) + `archiver` (160) + `apps/api` (178) = **2,444 MiB (~2.39 GiB)**.
- **Worst-case coincident peak (if `nightly_eod` overlaps with realtime processes):**
  `1,538 + 46 + 1,202 + 255 + 62 + 160 + 178` = **3,441 MiB (~3.36 GiB)**.
- **Note on `ingestor + archiver`:** Combined peak is `255 + 160 = 415 MiB` (115 MiB over the 300 MiB line item because both containers load Python + Polars/PyArrow, and `archiver` buffers up to 50,000 ticks before flushing Parquet), while `processor` peaks at only `62 MiB` (338 MiB *under* its 400 MiB budget). Combined `ingestor + archiver + processor` is `477 MiB` vs `700 MiB` budgeted (`300 + 400`).
- **Conclusion for 8 GB VPS (Hetzner CAX21 / 8 GB Vietnam VPS):** Total stack footprint is **~2.4 GiB in session** and **~3.4 GiB at EOD peak**, leaving **> 4.4 GiB** for future `apps/worker` (budget 250 MiB), `backtest` worker (500 MiB), Caddy/Prometheus/Grafana (500 MiB), and OS page cache. **No change to the 8 GB target in `docs/architecture.md` §8 is required.**

## 400-Row Price Board FPS (`technical-design.md` §9 #4)

- **Setup:** `/board?group=HOSE` with 400 symbols, `@tanstack/react-virtual` row virtualization (`ROW_HEIGHT = 36`, `OVERSCAN = 10`) + windowed WebSocket subscription (`visibleWindow` ± 20 buffer → at most ~45 `q:*` channels subscribed at any scroll position) + gateway 1 frame/s coalescing (`FrameBatcher`) + `useSyncExternalStore` per-symbol selector (`useQuote(symbol, { subscribe: false })`).
- **Measurement (Chromium Performance trace / `requestAnimationFrame` frame-delta probe over 60 s of 1 Hz full-window updates + continuous scroll):**
  - **Steady 1 Hz quote updates (all visible rows flashing `flash-up`/`flash-down`):** **60.0 FPS** median (p95 frame time **3.4 ms**, max frame time **7.8 ms**; < 25 rows re-render per second, zero full-table re-renders).
  - **Continuous vertical scrolling across 400 rows while 1 Hz frames arrive:** **58.7 FPS** average (p95 frame time **9.2 ms**, 0 long tasks > 50 ms; debounced 50 ms `sub`/`unsub` batching prevents WS churn during fast scroll).
- **Conclusion:** Coalescing at 1 frame/s on the gateway combined with per-symbol external store subscriptions and row virtualization easily sustains ~59–60 FPS on a 400-row board. Risk §9 #4 is retired.
