# Realtime foundation — S3 (merged plan P2a)

**Status:** Shipped 2026-11-24 (PR #5). Covers P2.1 and P2.2 of `docs/sprint-plan.md`. The P2.0 DNSE spike is **partial** (see `realtime-pipeline.md`; live rerun pending).
Verify against `packages/contracts/src/{market-data.ts,ws.ts}`, `data/src/gemtrade_data/marketdata/`, `data/src/gemtrade_data/cli.py` (`md` commands) before relying on this doc.

**Drift since first write (S4, 2026-11-24, see `realtime-pipeline.md`):**
- Pydantic message models are now strict (`px=125300.0` rejected); the S3 deferred minor is closed and `binance`, replay and Parquet callers emit ints.
- Replay is also a looping `TickSource` for `ingest` (no `CLOSED` at EOF); `md replay --market` and `ingest --replay-market` pick the market (default: symbol prefix, else HOSE).
- `md build-replay --src dnse --date D --out FILE` builds a replay file from the archiver's bronze Parquet.
- `TickBus.publish_sys` also writes `sys:state` (last phase per market, active source) in the same MULTI; `publish_ticks` pipelines XADDs and persists `ingest:seq:{date}`. `sys:session` gained `source_switch`.
- The DNSE stream spike was run on a day without a session; stream auth, limits and subscribe rules are verified, trade fields are not.

**Source files merged:** local plan `docs/superpowers/plans/2026-11-23-p2a-realtime-foundation.md`; implementer reports, task reviews and the whole-branch review fix wave. Implements `docs/architecture.md` §5.7 and TD-04.

## Scope

Wire contracts for ticks, session events and the WebSocket protocol; a market clock (live/replay); a Valkey bus; a Binance trade source; recording to Parquet and replay at ×1/×10/×60. No processor, WebSocket server or browser realtime yet (S4).

## Decisions locked

| Decision | Why |
|---|---|
| `Tick` v1 `{v:1, src, sym, ts (epoch ms UTC), px int, vol int (per tick), side B\|S\|U, seq?}`; prices/volumes scaled ints (ADR-14). Also `Book`, `IndexTick`, `Bar1m`, `SessionEvent`, `ClockEvent`; phases `ATO, CONT, BREAK, ATC, CLOSED` | Same int-scaling rule as `/bars`. |
| WS v1 (`ws.ts`): client ops `sub`/`unsub`/`ping`; channels `q:`, `bar:<sym>:1m`, `idx:`, `user:`; ≤200 channels per connection; server frames `hello, snap, q, bar, evt, sys, pong, err` (codes `bad_channel, too_many_channels, rate_limited`) | Quote rows are tuples `[sym, px, chg, chgPct, cumVol]` for compact frames. |
| Contracts are emitted into the JSON Schema bundle (`$defs` Tick, SessionEvent, ClockEvent, …) and pydantic `_generated.py` | Python publishes the same shapes TS validates. |
| Crypto symbols `BINANCE:<SYM>`, price scale 8; `to_scaled` is exact (rejects more decimals than the scale, NaN/Inf) | No silent rounding. |
| `TickBus`: `XADD md:ticks MAXLEN ~ 2,000,000` with flat fields; system events on `sys:session`; raises `BusFullError` on Valkey OOM | Bounded stream; failure is loud. |
| `MarketClock`: `LiveClock` (wall time) and `ReplayClock` (`advance_to` is monotonic, never goes back) | TD-04: one clock for jobs and replay. |
| Binance WS source: reconnect with backoff only around connect/receive; malformed or non-object frames are skipped | A bad frame never kills the stream. |
| Replay: wait `(ts_next − ts_prev)/speed` capped at 5 s, scheduled on a wall-clock timeline (no drift: 10-min recording = 60 s at ×10); publishes `CONT`, `clock` events per replayed second, and `CLOSED` in `finally` (also on failure); clock seeded with the first tick's ts before `CONT` | Demo and tests are deterministic (sleep and monotonic injected). |
| CLI `gemtrade-data md live\|record\|replay`; `VALKEY_URL` default `redis://localhost:6380/0` | README "Realtime market data (dev)". |
| Valkey tests: marker `redis`, DB 15 via `TEST_VALKEY_URL`; `REQUIRE_VALKEY=1` (CI) fails instead of skipping; `data test:db` runs `db or redis` | CI used to skip Valkey tests silently. |

## Live numbers (2026-11-23)

Binance record 10 min: 91,913 ticks. Replay ×10 of that file: 60 s.

## Not done / deferred

- **P2.0 DNSE stream spike, live part** (tick rate, session events, lag, disconnect): partial in S4, notes in `docs/superpowers/notes/p2-dnse-stream.md`; rerun on a trading day.
- Minors: spurious `Model` RootModel in `_generated.py`; CLI error mapping for missing file / bad Parquet / Valkey errors; replay loads the whole file in memory; backoff does not escalate on garbage-only frames; `VALKEY_URL` outside `Settings`, client not closed; no KeyboardInterrupt test; dev `md:ticks` holds ~192k entries (`XTRIM md:ticks MAXLEN 0` to clear).
