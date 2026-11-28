# P2 source→browser latency (architecture §5.7.5, AT-S4-10)

> **Status 2026-11-28: measured, SLO not met.** p95 = **1.84 s** against the ≤ 1.5 s target (p50 0.93 s, p99 2.20 s, max 2.84 s), real VN day replayed ×1 for 16 min to 20 browser tabs. Almost all of the delay is the two 1 s coalescing stages in series (processor, then gateway); the network and browser hop is a few ms.

## What is measured, and why not `ts`

The SLO table says "`ts` gốc trong frame". Under replay a tick's `ts` is the historical trade time (2026-11-23), so `browser time − ts` is days. Even live, `ts` is the exchange's trade time on DNSE's clock, so it would mix DNSE's own delay and clock skew into ours. The measurement here is the **pipeline delay** of every tick:

> delay(tick) = wall time a browser tab first receives a `q` row that already includes the tick − wall time the tick was `XADD`ed to `md:ticks`

- **Ingest time:** the `md:ticks` entry id is the Valkey server's wall clock in ms at `XADD`. Valkey runs in the Docker Desktop VM; its clock was compared with the host via `TIME` bracketed by two host reads at the start and the end of the run: offset −0.04 ms and +0.31 ms (±3 ms), so the ids are on the host clock to within a few ms.
- **Browser time:** `Date.now()` in the page when the WebSocket `message` event fires (host clock; headless Chromium on the same machine).
- **"Includes the tick":** the processor's quote `vol` is the running sum of tick volumes (`QuoteBook.apply`), and every `q` row carries `vol`. For tick *k* of a symbol, the first row with `vol ≥ base + Σ vol₁..ₖ` is the first update that reflects it. `base` (volume before the analysed window) is calibrated per symbol as the offset that matches the most distinct row volumes exactly: it matched **100% of distinct row volumes for all 10 symbols** (e.g. FPT 559/559), so the mapping is exact, not approximate.
- A tick counts for a tab only if the tab had already received that symbol's channel (snap or `q`) before the tick. 16,966 (tick, tab) pairs; 8 were censored (no later row before the run ended).
- This is the delay a trader sees, including both coalescing waits. It is per tick, so a tick that just misses a publish is counted with its full wait.

The probe is `apps/web/e2e/latency-probe.mjs` (not run by CI): it opens N guest tabs on `/board`, records every `q` row and `snap` per tab, then reads `md:ticks` with `XRANGE` over the run window and computes the delays. Each `q` frame also carries the gateway's send time (`ts`), which splits the hop gateway → browser.

## Setup

- 2026-11-28, 17:45–18:01 VN, macOS laptop (Apple M5, 16 GiB). Branch `fix/realtime-candles` at `71ecee3`.
- Compose `gemtrade`: `postgres`, `valkey`, `processor` (`gemtrade-data process --clock replay`, container built from the `feat/p3-s5` code that is on `main`). Ingestor/archiver containers not running.
- Ingest: `gemtrade-data md replay --speed 1 --market HOSE` on the 2026-11-23 DNSE capture (`dnse-2026-11-23.parquet`, see `p2-ram-remeasure.md`), trimmed to ticks from 09:15 VN so the run starts in the continuous session: 192,552 ticks, ~690 per minute (futures `41I1GC000` ~290/min, FPT ~150/min). 11,561 ticks were `XADD`ed during the window.
- Host: `apps/api` (`node dist/server.js`, `NODE_ENV=production`, `TRUST_PROXY=127.0.0.1`, `MARKET_CLOCK=replay`) and `vite preview` (:4173) of the production web build, proxying `/api` and `/ws`.
- Browser: `node apps/web/e2e/latency-probe.mjs --tabs 20 --minutes 16 --lookback-minutes 3`: 20 headless Chromium contexts on `/board?group=HOSE`, each with its own `CF-Connecting-IP` and scrolled to one of the 10 trading HOSE stocks (ACB … VNM), 7,992 `q` rows received in total.

## Results (16.0 min, 20 tabs, 16,966 tick×tab samples)

| | p50 | p95 | p99 | max |
|---|---|---|---|---|
| **`XADD md:ticks` → browser receives** | **928 ms** | **1,843 ms** | **2,199 ms** | **2,844 ms** |
| `XADD md:ticks` → gateway sends the `q` frame | 924 ms | 1,843 ms | 2,199 ms | 2,844 ms |
| `XADD md:ticks` → processor `PUBLISH q:{sym}` (separate 4-min sample right after, 2,237 ticks) | 667 ms | 1,425 ms | 1,681 ms | 2,171 ms |

Gateway → browser is ≤ ~4 ms at every percentile (same machine). Per symbol p95 ranges from 1.28 s (ACB) to 2.20 s (SSI); busy symbols are not worse than quiet ones.

## Reading

- **SLO not met: p95 1.84 s > 1.5 s.** The architecture budget assumes one coalescing stage (≤ 1 s); the pipeline has two in series: the processor's `Coalescer` (≤ 1 publish/s/channel) and the gateway's `FrameBatcher` (1 Hz per socket). A tick that just misses both waits up to ~2 s, which is what p99/max show.
- **Processor stage is above its own 1 s bound in replay** (p95 1.43 s): with `--clock replay` the coalescer's "now" is the replay clock, which only advances when a tick (or clock event) arrives, so a pending quote can wait for the next tick after its 1 s is up. A live processor uses the wall clock; the live figure for this stage is expected lower but is not measured.
- Options (not done here, need a decision): keep one rate limit instead of two, e.g. the processor publishes every quote change (or on the leading edge) and only the gateway's `FrameBatcher` limits each socket to 1 frame/s. The gateway already checks every 250 ms (`DEFAULT_TICK_INTERVAL_MS`) and sends as soon as 1 s has passed since its last `q` frame, so on its own it adds ≤ 1 s; that should bring p95 to roughly 1.1 s.
- Not covered: a live DNSE session (DNSE's own delay before `XADD`), a remote network hop, full-market density.

## Re-run

```bash
# stack as above, then a replay started a minute or two earlier:
cd apps/web && node e2e/latency-probe.mjs --base http://localhost:4173 --tabs 20 --minutes 16 --out latency.json
```
