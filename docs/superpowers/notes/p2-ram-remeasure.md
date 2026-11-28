# P2 RAM re-measure & 400-row board FPS (technical-design §9 #3, #4; P2.11; AT-S4-11)

> **Status 2026-11-28: re-measured.** A real VN trading day (2026-11-23) replayed at ×10 for 32 minutes through the full stack, with 20 guest tabs on `/board?group=HOSE`, each on its own live socket. The total stays inside the architecture §8 budget. One line item is over: `ingestor + archiver` peaks at 536 MiB against 300 MiB. The board holds 60 FPS. The 2026-11-27 numbers are withdrawn (see the last section).

## Environment

- Date 2026-11-28 (01:23–01:56 VN; 18:23–18:56 UTC on 2026-11-27). macOS laptop (Apple M5, 16 GiB RAM), Docker Desktop VM limited to 7.75 GiB. Branch `feat/p2-s4`, at `6628c70`.
- Compose project `gemtrade`:
  - Base services, already running: `postgres` (TimescaleDB 16), `valkey`, `mailpit`.
  - Profile `batch`, idle, no run in progress: `dagster-webserver`, `dagster-daemon`.
  - Profile `realtime`: `ingestor`, `processor` (`--clock replay`), `archiver`. Started with `--no-deps` so the running base containers were not recreated.
- Host processes:
  - `node apps/api/dist/server.js` (REST + `/ws?v=1` gateway) with `TRUST_PROXY=127.0.0.1`, `APP_ORIGIN=http://localhost:4173`, `NODE_ENV=production`.
  - `vite preview` on `:4173` serving the production build of `apps/web`, proxying `/api` and `/ws` to `127.0.0.1:3001`.
  - Headless Chromium (Playwright): 20 browser contexts, viewport 1600×1000.

## Replay data

The bronze archive held no DNSE tick day: the `bronze` volume contains only `binance/ticks/dt=2026-11-23` and `dnse_lightspeed/ohlcv_1d`. The only VN intraday recording on disk is the S3 spike capture `data/.bronze/spike/dnse-rest-2026-11-23.jsonl`: DNSE REST `/price/{symbol}/trades` for 2026-11-23, 09:00:00–14:59:21 VN. It has 199,134 trades:

| Instrument | Trades |
|---|---|
| `41I1GC000` (futures) | 130,124 |
| FPT | 21,566 |
| SSI | 8,877 |
| HPG | 6,540 |
| TCB | 5,924 |
| VCB | 5,890 |
| VNM | 3,375 |
| VIC | 3,177 |
| MSN | 3,010 |
| MWG | 2,563 |
| ACB | 2,543 |
| SHS (HNX) | 2,533 |
| PVS (HNX) | 1,641 |
| ACV (UPCoM) | 1,182 |
| CVPB2630 (CW) | 153 |
| CHPG2634 (CW) | 36 |

The capture also has 14,448 index snapshot rows, which were left out.

The rows went through the production mapping (`realtime.dnse_messages.map_trade_row`, `src="rest_poll"`, instruments from the dev DB). They were written in the archiver layout as `data/.bronze/bronze/rest_poll/ticks/dt=2026-11-23/capture-2026-11-23.parquet`, then merged with the README command:

```bash
cd data
uv run gemtrade-data md build-replay --src rest_poll --date 2026-11-23 \
  --bronze-dir .bronze/bronze --out .bronze/replay/dnse-2026-11-23.parquet   # 199,134 ticks
REALTIME_INGEST_ARGS="--primary replay --replay-file /replay/dnse-2026-11-23.parquet --replay-speed 10 --replay-market HOSE --session always" \
REALTIME_PROCESSOR_CLOCK=replay docker compose -p gemtrade -f infra/docker-compose.yml --profile realtime up -d --build --no-deps ingestor processor archiver
```

All of it is real VN data, but only 10 HOSE stocks and 2 HOSE CWs out of the 434 rows on `/board?group=HOSE` trade. The board traffic is therefore a real day for those symbols, not full-market density.

**Traffic check before sampling:**
- `PUBSUB NUMSUB q:FPT q:ACB q:VNM` returned 1 each: the gateway holds one shared subscriber.
- `quote:FPT` moved through the day: `px` 44,900 → 45,350, `vol` 24.2 M at the end of the session.
- `ohlcv_1m` received the session's bars.
- The `md:ticks` consumer groups `processor` and `archiver` stayed at `lag` 0.

The replay covered 09:00–15:00 within the 32 minutes, then looped (`--session always`).

## 20 live sockets

Each Playwright context sends `CF-Connecting-IP: 198.51.100.{1..20}`. The Vite proxy forwards the header. The API trusts it because the proxy peer `127.0.0.1` is listed in `TRUST_PROXY`. An init script wraps `WebSocket` in each tab to count frames, channels and close codes.

- **Open sockets:** 20/20 in all 159 samples (every 10 s), each tab opened exactly 1 socket, and no close events occurred, so no 1008. On the API side, `lsof -p <api> -iTCP:3001 -sTCP:ESTABLISHED` showed 20 connections.
- **Channels per tab:** 53–81 subscribed `q:*` channels (75vh window + overscan + ±20 buffer). This matches the expected 50–80.
- **Tab placement:** each tab was scrolled so its window held a different active symbol (ACB, FPT, HPG, … VNM).

## RAM (MiB)

Containers: `docker stats --no-stream` MEM USAGE every 10 s, 157 samples. The API row uses macOS `footprint`, because `ps` RSS undercounts compressed pages under memory pressure: RSS fell to 27 MiB while the footprint was 98 MB. The footprint was sampled in a 6-minute rerun with the same 20 tabs right after the main run. RSS in the main run started at 102 MiB.

| Process | Start | 15 min | 30 min | Peak | Avg CPU | Architecture §8 budget |
|---|---|---|---|---|---|---|
| `postgres` | 1,157 | 1,155 | 1,156 | 1,159 | 4.4% | 2,048 |
| `valkey` | 41 | 47 | 53 | 54 | 2.1% | 256 |
| `dagster-webserver` | 203 | 203 | 203 | 204 | 2.1% | Dagster ~1,200 |
| `dagster-daemon` | 372 | 260 | 372 | 373 | 13.0% | (in Dagster) |
| `ingestor` | 367 | 382 | 382 | 382 | 3.1% | `ingestor + archiver` 300 |
| `archiver` | 94 | 128 | 137 | 154 | 2.2% | (in `ingestor + archiver`) |
| `processor` | 56 | 56 | 56 | 57 | 4.0% | 400 |
| `apps/api` (Node + `/ws`, 20 sockets) | 65 (idle) | 98 | 98 | 98 | — | 300 |
| **Server total (sum of peaks)** | | | | **2,482 (2.42 GiB)** | | 4,504 for these lines; 8 GiB VPS |
| `mailpit` (dev only) | 36 | 36 | 36 | 39 | 0.2% | — |
| `vite preview` (dev only; Caddy serves static in prod) | 73 | 20 | 19 | 73 (RSS) | — | — |
| Chromium, 20 headless tabs (client side) | 4,508 | 3,990 | 3,777 | 5,518 (RSS sum) | — | not a server budget |

**Verdict vs architecture §8–§9:**

- **Total: within budget.** 2.42 GiB at the in-session peak, against the 8 GiB VPS (the budget lines for these services add up to ~4.4 GiB). Adding P1's `nightly_eod` peaks still fits: Postgres 1,538 and Dagster ~1,200 give ≈ 3.4 GiB. The dev laptop also fits, with the Docker VM capped at 7.75 GiB on 16 GiB: containers used ~2.4 GiB and Chromium another 4–5.5 GiB.
- **Over budget: `ingestor + archiver` = 536 MiB vs 300 MiB.**
  - The ingestor is 382 MiB on its own, because `ReplaySource` loads the whole replay file (199k ticks as pydantic `Tick` objects) into memory. The live `dnse` / `rest_poll` sources do not hold a file, so the live figure is still unmeasured.
  - The archiver rises to 154 MiB as its 50k-row buffer fills.
  - All three Python realtime services together (`ingestor + archiver + processor`, 593 MiB) stay under their combined 700 MiB. Either rebalance the line items in architecture §8 or stream the replay file instead of loading it.
- **Other line items: under budget.** `processor` (57/400), `apps/api` (98/300), `valkey` (54/256), `postgres` (1,159/2,048) and Dagster (577/1,200).

## Gateway frame rate

The figures below are averages over 31.5 minutes, from the `q` frames counted in each tab:

- **Per socket:** 0.55–0.88 `q` frames/s (max 1.08 in any 10 s sample, i.e. 1 Hz plus sampling jitter). The 1-frame/s coalescing holds.
- **Rows per frame:** 1–2.3 rows/s per tab, depending on how many active symbols are in the window.
- **Whole gateway:** ~16.8 frames/s and ~30 quote rows/s across the 20 sockets.
- **Also received:** `snap` frames on window changes (53–709 per tab) and `pong` every ~25 s.
- **Quiet stretch:** traffic dropped between minutes 21 and 28 (late-session lull before the loop). No socket closed.

## 400-row board FPS (technical-design §9 #4)

- **Setup:**
  - Tab 0 of the 20, at `/board?group=HOSE` (434 rows, 41 `tr[data-symbol]` in the DOM thanks to virtualization), scrolled to FPT.
  - A `requestAnimationFrame` frame-delta probe ran 60 s with the board still and 60 s with continuous programmatic scrolling (0.5 px per frame, top↔bottom). A `MutationObserver` counted `flash-up`/`flash-down`.
  - Repeated at minutes 3, 14 and 28, while the other 19 tabs kept streaming.
- **Results:**

| Window | FPS | p95 frame | Max frame | Frames > 50 ms | Flashes/s in view |
|---|---|---|---|---|---|
| min 3, still | 60.0 | 16.7 ms | 16.8 ms | 0 | 0.4 |
| min 3, scrolling | 60.0 | 16.8 ms | 16.8 ms | 0 | 0.4 |
| min 14, still | 60.0 | 16.7 ms | 16.8 ms | 0 | 0.4 |
| min 14, scrolling | 60.0 | 16.7 ms | 16.8 ms | 0 | 0.3 |
| min 28, still | 60.0 | 16.7 ms | 16.8 ms | 0 | 0.4 |
| min 28, scrolling | 60.0 | 16.7 ms | 33.3 ms | 0 | 0.4 |

- **Verdict:** 1-frame/s coalescing plus virtualization holds 60 FPS on a 434-row board with 20 concurrent sockets. Risk §9 #4 is retired for this load.
- **Limits of this measurement:**
  - Headless Chromium paces rAF at 60 Hz and does not reflect GPU compositing on a slow client.
  - The scroll was slow (30 px/s).
  - Only 0.3–0.4 visible rows flashed per second, because only 12 HOSE symbols trade in the capture. Full-market flash density (every visible row each second) is still unmeasured. Redo this with a full-market DNSE recording once the archiver has captured a live session.

Probe: `apps/web/e2e/board-load-probe.mjs`. It is not a Playwright spec and CI does not run it:

```bash
node apps/web/e2e/board-load-probe.mjs --base http://localhost:4173 --tabs 20 --minutes 32 --fps-at 3,14,28 --out probe.json
```

## Problems hit during the run

- **Processor crash loop.** After the realtime E2E had run against the dev Valkey, the processor crash-looped at start (`process failed: 1 validation error for BarEvent: tf extra_forbidden`). `apps/web/e2e/realtime.spec.ts` (`makeBarJson`) writes `bar1m:FPT` with a `tf` field, which the strict `BarEvent` rejects in `_restore_bars`. Deleting `bar1m:FPT` let it start. The E2E fixture should drop `tf` or clean up the key.
- **No `q:*` publishes after the crash loop.** After those restarts the processor updated `quote:*` but published no `q:*` (bars came out `closed:true` on every update): its replay clock was stuck ahead of the replayed tick time, so the coalescer never released again. One `docker restart gemtrade-processor-1` fixed it, and the measurement started after that. Root cause not investigated.
- **Shifted bars left in `ohlcv_1m`.** The looping replay shifts timestamps forward, so the processor wrote 1,597 `ohlcv_1m` rows for 2026-11-23 after 15:00 VN (08:00–10:04 UTC). They were not deleted (the delete was not approved in this session). Remove them with `DELETE FROM ohlcv_1m WHERE ts >= '2026-11-23 08:00Z' AND ts < '2026-11-24'` if they get in the way.

## Why the 2026-11-27 numbers were withdrawn

That run replayed `binance-2026-11-23.parquet` (BTCUSDT/ETHUSDT), so no `q:{HOSE symbol}` traffic reached the board. All 20 tabs also shared one IP behind the Vite proxy, and the 5-connections-per-IP guest cap left at most 5 sockets live; the rest were closed with 1008. Its RAM and FPS figures therefore measured neither gateway fan-out nor board load. It also claimed "≈45 channels per tab" and "50 ms debounced batching", which do not match the code.
