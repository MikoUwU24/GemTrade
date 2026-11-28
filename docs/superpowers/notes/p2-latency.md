# P2 source→browser latency (architecture §5.7.5, AT-S4-10)

> **Status 2026-11-28: SLO met after the fix.** With the processor publishing every 250 ms per channel (`1df663d`, gateway still 1 Hz per socket), p95 = **1.24 s** ≤ 1.5 s (p50 0.76 s, p99 1.55 s, max 2.25 s), real VN day replayed ×1 for 16 min to 20 browser tabs. The first run, with the processor at 1 s, gave p95 1.84 s (not met): two 1 s coalescing stages in series. The network and browser hop is a few ms in both runs.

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

## Run 1: processor 1,000 ms (16.0 min, 20 tabs, 16,966 tick×tab samples)

| | p50 | p95 | p99 | max |
|---|---|---|---|---|
| **`XADD md:ticks` → browser receives** | **928 ms** | **1,843 ms** | **2,199 ms** | **2,844 ms** |
| `XADD md:ticks` → gateway sends the `q` frame | 924 ms | 1,843 ms | 2,199 ms | 2,844 ms |
| `XADD md:ticks` → processor `PUBLISH q:{sym}` (separate 4-min sample right after, 2,237 ticks) | 667 ms | 1,425 ms | 1,681 ms | 2,171 ms |

Gateway → browser is ≤ ~4 ms at every percentile (same machine). Per symbol p95 ranges from 1.28 s (ACB) to 2.20 s (SSI); busy symbols are not worse than quiet ones.

## Run 2: processor 250 ms (16.0 min, 20 tabs, 17,218 tick×tab samples)

Same method, file, tabs and flags; 2026-11-28, 19:40–19:56 VN, branch at `1df663d`. The processor ran on the host (`uv run gemtrade-data process --clock replay`, same code as the container image, Compose container stopped meanwhile). 12,159 ticks were `XADD`ed in the window, 8,088 `q` rows received; `base` again matched 100% of distinct row volumes for all 10 symbols; Valkey clock offset −0.8 ms; 0 censored pairs.

| | p50 | p95 | p99 | max |
|---|---|---|---|---|
| **`XADD md:ticks` → browser receives** | **756 ms** | **1,244 ms** | **1,551 ms** | **2,249 ms** |
| `XADD md:ticks` → gateway sends the `q` frame | 755 ms | 1,242 ms | 1,550 ms | 2,248 ms |
| `XADD md:ticks` → processor `PUBLISH q:{sym}` (4-min sample right after, 2,197 ticks) | 252 ms | 905 ms | 1,056 ms | 1,738 ms |

Per symbol p95: 1.18 s (VIC) to 1.49 s (HPG); every symbol is under 1.5 s.

**Valkey publish rate:** `INFO commandstats` `cmdstat_publish` rose by 9,895 over the 969 s window = **10.2 PUBLISH/s** in total (all `q:`, `idx:`, `bar:` channels plus `md replay`'s 1/s `sys:session` clock events), against 10.6 `XADD`/s of ticks. For `q:*` alone, a pattern subscriber counted 1,070 publishes in 240 s = 4.5/s, against 780 in 240 s = 3.3/s with the 1 s interval (+37%; the 4× worst case only applies to a symbol trading more than 4 times a second). Valkey spent 1.7 µs per PUBLISH. Browsers still get at most 1 `q` frame per second per socket (the gateway's `FrameBatcher` is unchanged), so browser traffic did not change: 8,088 rows against 7,992.

## Reading (run 1)

- **SLO not met: p95 1.84 s > 1.5 s.** The architecture budget assumes one coalescing stage (≤ 1 s); the pipeline has two in series: the processor's `Coalescer` (≤ 1 publish/s/channel) and the gateway's `FrameBatcher` (1 Hz per socket). A tick that just misses both waits up to ~2 s, which is what p99/max show.
- **Processor stage is above its own 1 s bound in replay** (p95 1.43 s): with `--clock replay` the coalescer's "now" is the replay clock, which only advances when a tick (or clock event) arrives, so a pending quote can wait for the next tick after its 1 s is up. A live processor uses the wall clock; the live figure for this stage is expected lower but is not measured.
- Options (run 1):  keep one rate limit instead of two, e.g. the processor publishes every quote change (or on the leading edge) and only the gateway's `FrameBatcher` limits each socket to 1 frame/s. The gateway already checks every 250 ms (`DEFAULT_TICK_INTERVAL_MS`) and sends as soon as 1 s has passed since its last `q` frame, so on its own it adds ≤ 1 s; that should bring p95 to roughly 1.1 s. **Chosen (option A):** keep the gateway at 1 Hz and lower the processor interval to 250 ms (run 2, p95 1.24 s).
- Not covered: a live DNSE session (DNSE's own delay before `XADD`), a remote network hop, full-market density.

## Reading (run 2)

- The processor stage now adds p50 0.25 s, p95 0.9 s; the processor's p95 is still above 250 ms because under `--clock replay` the coalescer's clock only moves when a tick arrives (see run 1). The remaining delay is mostly the gateway's 1 Hz frame (uniform 0–1 s wait).
- Not covered: a live DNSE session (DNSE's own delay before `XADD`), a remote network hop, full-market density.

## Re-run

```bash
# stack as above, then a replay started a minute or two earlier:
cd apps/web && node e2e/latency-probe.mjs --base http://localhost:4173 --tabs 20 --minutes 16 --out latency.json
```
