# Realtime pipeline — S4 (merged plan P2c)

**Status:** Code complete and reviewed on `feat/p2-s4` (2026-11-24), PR to `main` together with `accounts-and-watchlists.md`. Covers P2.3, P2.4, P2.5, P2.10 and **P2.0 partially** of `docs/sprint-plan.md` (S4).
- **Final targeted fix (commits `a1954ce..6cfe394`, five commits): tests were written but NOT run**, per the user's "code only, no running tests" instruction; only ruff, format and mypy were run on it. The suites last ran green at `69ca36a` (unit 693 passed; `db or redis` 124 passed, 1 skipped).
- **DNSE stream field mappings are unverified against a live trading session.** 2026-11-24 had no session (DNSE `working-dates` starts 2026-11-25; no trades on DNSE or VNDirect). Auth, subscribe rules and limits were verified live; trade fields come from REST history of 2026-11-23. **Live session 2026-11-30:** mappings confirmed against the DNSE daily REST bars (see `docs/superpowers/notes/p2-dnse-stream.md`, "Live session 2026-11-30"); no field fix was needed. Open: a public-board comparison, the HNX post-close (PLO) phase mapped to `CONT`, and a stream auth rejection on clock skew that stops the `dnse` source for good.
- **2026-11-28 (`124e8fa`, `4c5af6a`):** the processor logs and skips a corrupt `quote:*`/`bar1m:*` entry on restore instead of crash-looping; under a replay clock a tick > `REPLAY_REWIND_MS = 60_000` behind the clock or the symbol's state (looped/restarted replay) rewinds the clock and resets that symbol's quote/bar state, and the `Coalescer` releases when time moves backwards. Live clocks never reset (a late live tick keeps the day's volume).
- **2026-11-28 (`fix/realtime-candles`):** the 2 h `start_offset` of the `ohlcv_5m`/`ohlcv_15m`/`ohlcv_1h` refresh policies (decision table below) left every 1m bar written more than 2 h after its bucket unmaterialized, and below the watermark the real-time union skips raw rows, so a replayed past day, a backfill or a processor outage left 5m/15m/1h empty (`ohlcv_5m` had no rows for 2026-11-23 on the dev DB). Migration `20270118000005` re-adds the policies with `start_offset => '30 days'` (only invalidated buckets are recomputed, so the window is cheap) and `20270118000006..8` run one full `refresh_continuous_aggregate` each: dbmate sends a migration file as one implicit transaction, which `refresh_continuous_aggregate` refuses, so each `CALL` is its own `transaction:false` file. Backfills older than 30 days need a manual refresh (README, `docs/srs/03-realtime.md` §6). Test: `data/tests/test_bars_repo.py::test_refresh_policy_materializes_late_bars_days_old` (red on the old policy, green after). BR-23.
- **2026-11-28 (`fix/realtime-candles`, `1df663d`):** the processor's `Coalescer` interval for `q:`/`idx:`/forming `bar:` moved from 1,000 ms to **250 ms per channel** (`PUBLISH_INTERVAL_MS`, default of `ProcessorOptions.publish_interval_ms`; no env/CLI knob). Reason: with the gateway's 1 Hz per-socket `FrameBatcher` behind it, two 1 s limits in series measured p95 1.84 s source→browser against the 1.5 s SLO (AT-S4-10, `docs/superpowers/notes/p2-latency.md`). The gateway stays at 1 Hz, so browsers still get ≤ 1 `q` frame/s; Valkey publishes rise up to 4× for busy symbols. Closed bars still publish immediately. Supersedes the "Quote publish ≤ 1/s/symbol" row of the processor decision table below.
- P2.11 (RAM re-measure with replay ×10 and the four services) and P2.6/P2.9 (WS gateway, `/board`, live 1m chart) are shipped in [`gateway-and-price-board.md`](gateway-and-price-board.md) (2026-11-27).

Verify against `data/src/gemtrade_data/realtime/`, `adapters/dnse_{stream,catalog}*.py`, `jobs/{seed_reference,derivatives_catalog}.py`, `cli.py` (`ingest`, `process`, `archive`, `seed-*`, `md build-replay`), `infra/docker-compose.yml` (profile `realtime`), `db/migrations/202612{22,23}*` before relying on this doc. Spike evidence: `docs/superpowers/notes/p2-dnse-stream.md`.

**Source files merged:** local plans `docs/superpowers/plans/2026-11-24-p2c-realtime-pipeline.md`, `2026-11-24-s4-shared-interfaces.md` (Valkey keys, contracts, tables); the P2c SDD ledger, implementer reports (tasks 1-9, final fix wave, targeted fix) and the whole-branch review. Builds on `realtime-foundation.md` (bus, clock, replay, Binance) and `data-foundation.md` (instruments, DNSE REST client).

## Scope

Ticks from DNSE (or Binance/replay) flow through an ingestor with active-standby failover into `md:ticks`; a processor builds 1m bars, quotes and coalesced pub/sub; an archiver writes ticks to Parquet; `ohlcv_1m` plus intraday continuous aggregates hold history; the CW and VN30-futures catalog, the VN30 group, `VN30F1M` and per-day reference prices exist. Three Compose services (profile `realtime`).

Out of scope: WS gateway, price board, live chart, `/quotes` REST (P2d); SSI streaming adapter (fixed IP, P8); real trading-core tick/band rules (P3); R2 upload of bronze (P8).

## Decisions locked — contracts and storage

| Decision | Why |
|---|---|
| New `quoteSchema`, `barEventSchema`, `SourceSwitchEvent` (`sysMessageSchema` gains `kind:"source_switch"`), emitted into the JSON Schema bundle and pydantic; **pydantic is strict** (`--strict-types`): `px=125300.0` and `"125300"` are rejected | Closes the S3 deferred minor. Callers (binance, replay, parquet) fixed to emit ints. Switch events are dumped `by_alias`. |
| `ohlcv_1m(symbol, ts, o,h,l,c, volume bigint)` hypertable + continuous aggregates `ohlcv_5m`, `ohlcv_15m`, `ohlcv_1h` (`materialized_only = false`, refresh every minute, 2 h start offset) | Real-time view reads include the open bucket. Revised old bars need a manual refresh. No `value` column (dropped from the contract). |
| `instrument_groups(code, symbol)`: `VN30` from DNSE `indexName=VN30` (30 members), `CW:<underlying>` rebuilt from `cw_details` | No seed CSV for VN30. An empty constituents answer must not wipe the group (guarded; found in review). |
| `continuous_futures_on(as_of)` + view `continuous_futures`: `VN30F1M` = earliest non-expired VN30 future with `last_trading_date >= date`, `VN30F2M` next | Computed from dates, not DNSE `symbolType`. On expiry day the expiring contract is still F1M; it rolls the next day. |
| `reference_prices(symbol, trading_date, ref, ceil, floor bigint, source, updated_at)`, `ref>0`, `floor<=ref<=ceil`, scaled like ticks | Real ref/ceil/floor (CW band follows the underlying, not 7%) instead of flat bands. Supersedes the earlier "CW 7%" ruling wherever a row exists. |
| Valkey keys per `2026-11-24-s4-shared-interfaces.md`: `md:bars:1m` stream; `quote:{sym}`, `bar1m:{sym}` hashes (field `json`); pub/sub `q:{sym}`, `bar:{sym}:1m`, `idx:{code}`; `sys:state` hash (`phase:{market}`, `source`, `source_ts`, written in the same MULTI as each `sys:session` publish); `ingest:seq:{date}` hash (TTL 4 days) | The gateway needs a snapshot for late subscribers; restarts need persisted dedupe marks. |
| Tick price scale per kind (VND 0, index 2, futures 1, crypto 8); DNSE prices ×`PRICE_UNIT` (thousand VND), volumes ×`VOLUME_UNIT` (stock/ETF/CW 10, futures 1) | Spike: stock/CW quantities on the wire are in units of 10 shares. |

## Decisions locked — ingestor and failover

| Decision | Why |
|---|---|
| `gemtrade-data ingest --primary binance\|replay\|dnse --standby replay\|rest_poll\|none` with `--session auto\|hose\|always`, `--replay-file`, `--replay-speed`, `--replay-market`, `--symbols`, `--poll-interval`; `--primary dnse\|rest_poll --standby replay` refused unless `--allow-replay-standby` | A replay standby behind a live feed would inject fake ticks. |
| Failover generic over an ordered `TickSource` list. In session, the active source with **no data frame for 30 s**, or a disconnect, switches to the standby, publishes `source_switch` and logs a warning; the primary returns after **≥ 120 s** of continuous health. Only the active source publishes. Only **data frames** (ticks incl. index snapshots, session events) reset the silence clock; heartbeats only clear `disconnected`. DNSE always also subscribes `VNINDEX` so ATO/ATC (no trades) still produce a frame every ~5 s | The §5.7.1 rule must catch a connected-but-stalled feed. An earlier ruling counted pings as liveness; the final review showed it never fails over, so the controller re-ruled it (one extra targeted fix). |
| Session policy per market (not HOSE-only wall clock); a live HOSE ATO/CONT/ATC phase counts as in session until 15:00 VN; a missing `trading_calendar` row for today means "weekday ⇒ trading day" (re-read every 300 s, guesses not cached) | Final review C1: the calendar horizon ended before today, so `in_session` was false all day and failover never ran. |
| Boundary dedupe by **shared seq high-water mark** per (sym, VN date) for DNSE-backed sources (`seq = totalVolumeTraded`); marks persisted in `ingest:seq:{date}` in the same MULTI as the XADDs. A seq standby's ticks are held 120 s (cap 200k) and published above the mark on switch-back. Binance/replay keep the 10 s `(sym, ts, px, vol)` window. Ticks with `vol 0` (index snapshots) bypass the mark | DNSE has no sequence field; the 10 s window was shorter than rest_poll lag. Seq is also what makes a restart exact. |
| DNSE stream adapter: WebSocket msgpack, HMAC auth (`hex(HMAC-SHA256(secret, "key:ts:nonce"))`), channels on board `G1`: `tick_extra` (side → `B/S/U`), `market_index.{VNINDEX,VN30,HNX,UPCOM}`, `session.{STO,STX,UPX,FIO}.G1`; futures by KRX code; client ping every 25 s; planned rollover before the 8 h cap. Symbols sharded over connections (200 pairs per connection, 10 per key) for a bounded universe, not the whole market | Spike. The server validates nothing on subscribe (an invented channel is "active"), so symbols are validated against `instruments`; a symbol unknown to REST is dropped once and logged. |
| Backfill from REST `/price/{symbol}/trades` after every reconnect **and on the first connection** (from the persisted mark's ts, else from the session open 08:45 VN) | Subscribe has no snapshot, so every (re)start leaves a gap. |
| Phase seeding: every (re)connect and every 60 s in session read REST `/market/trading-session` (STO/STX/UPX/FIO; reply wrapped in `tradingSessions`, latest row wins); an older snapshot never rolls back a newer pushed phase (ts guard per market); the ingestor publishes only phase *changes* | Found by the live handshake test. |
| Standby = `rest_poll` over `/price/{symbol}/trades?from=…&order=asc` (real ticks, not snapshots), in session only, interval `max(5 s, 0.514 s × N)` (≈12.9 s for 25 symbols) from `RequestBudget`: trades 10,000/h and 100,000/day, `rest_poll` takes 70%, backfill keeps the rest; trading-session 1,000/h shared | Provisional until in-session freshness is measured live. Covers a watchlist-sized universe, not the market. SSI standby infeasible on a laptop (fixed IP), deferred to P8. |
| Ingestor publishes in pipelined batches (`publish_ticks`): ~500 → ~40,000 ticks/s | Spike ATC peak is 1,482 trades/s; the first version (sync XADD per tick) would lag. |
| CLI `ingest` seeds reference prices at start for its own symbols; Compose services `init: true` | Quote bands; PID 1 must handle SIGTERM. |

## Decisions locked — processor, archiver, catalog

| Decision | Why |
|---|---|
| Bars by event `ts` (minute in exchange time, epoch ms floor 60,000), per-symbol late watermark: ticks ≤ 5 s late still revise the bar and re-upsert; later → logged and dropped (EOD batch is truth). `ohlcv_1m` upsert ≤ 1/s per symbol with buffered retry | A single global watermark dropped other symbols' bars (review, reproduced). |
| Quote publish ≤ 1/s/symbol via `Coalescer` plus once at bar close; XACK after hash and pub/sub are written; restart re-reads own pending, dedupes by last entry id per symbol | Review focus 1. Unknown symbol: logged once, acked, skipped. |
| Start-of-day seed quote (px = ref, vol 0), rolled **by the clock** not the first tick; limits prefer `reference_prices`, fall back to last `ohlcv_1d.close` + flat band (HOSE 7%, HNX 10%, UPCOM 15%, CW/futures 7%); limits reloaded every 300 s, a failed reload is logged and retried | Without rows CW/futures show `ref = 0`. P3 replaces the fallback. |
| Quote session comes from `sys:state` / `sys:session` (default CLOSED until an event; crypto CONT); futures use market `DERIVATIVES`, not HNX | |
| BINANCE:* are synthetic crypto instruments: quotes/bars live in Valkey only, no `ohlcv_1m` rows | P2d must not expect crypto in `/quotes` groups or `/bars`. |
| Archiver: consumer group `archiver`, flush each 5 min or 50k rows to `bronze/{src}/ticks/dt=YYYY-MM-DD/{first}-{last}.parquet` (architecture §5.3 layout), `*.tmp` → fsync → rename → fsync directories → **then** XACK (chunked); failure budget stops the read instead of growing the buffer; SIGTERM flushes; no `DATABASE_URL` needed | Review focus 4: crash before the file is durable leaves ticks pending. |
| `md build-replay --src dnse --date D --out FILE [--bronze-dir]` rebuilds a replay Parquet from archived ticks (sorted by (ts, seq), repeated (sym, seq) kept once, vol-0 snapshots kept); `ingest --replay-market` / `md replay --market` set the market (default: symbol prefix, else HOSE) | Demo and tests replay a real DNSE day; VN replay needs `--market HOSE` and `process --clock replay`. |
| Replay source in `ingest` mode loops instead of publishing CLOSED at EOF | A looping standby keeps the failover demo alive. |
| Catalog from DNSE REST: CW via `securityGroupId=EW` (477 on 2026-11-24), VN30 futures via `FU` filtered to `41I1…` (4), VN30 via `indexName=VN30`; symbol = KRX code; `future_details.last_trading_date` = third Thursday of the contract month (REST `finalTradeDate` is null); `cw_details` (strike, ratio, maturity, underlying) only from a manual CSV (`seed-derivatives --cw-file`, validated before any write) | DNSE exposes none of the CW terms. Expired = last trading date < today (rows kept); CW missing from a non-empty EW list with no detail row → `delisted`. |
| `ingest-daily` / `refresh-daily` restricted to stock/etf/index kinds | Otherwise the nightly DAG would fetch daily bars for 477 CW and futures. They have no daily history until a later phase. |
| `seed-reference [--symbols] [--date]` (DNSE `/price/{symbol}/secdef`, one request per symbol, no batch endpoint exists) in `job_runs`; Dagster asset `reference_prices`, job `preopen_reference`, schedule `preopen_reference_schedule` cron `0 6 * * 1-5` VN | The REST values published ~20:00 already hold the next session's limits. Run order: futures, CW, ETF, stocks. Retries 3× with 2 s/4 s backoff on unavailable, commits per row, stops (keeping rows) on auth/unavailable. |
| Dagster assets `derivatives_catalog`, `instrument_groups` after `instruments` | |

## Numbers (2026-11-24)

- Failover demo (Binance live primary, replay standby, iptables egress cut in the ingestor netns): switch logged 30.4 s after the last primary tick (< 45 s target).
- Ingestor throughput 4.3k → ~40k ticks/s after pipelining. Replay ×10 of 91.9k Binance ticks: ~3 min with the old 500 ticks/s ingestor.
- Spike (REST history 2026-11-23, 16 instruments): 199k trades, 14.8/s average over the continuous session, peak 1,482/s at ATC; VN30F1M alone 130k trades (9.6/s); FPT 1.09/s average.
- Catalog: 477 CW, 4 VN30 futures, VN30 group of 30; `VN30F1M` = `41I1GC000` (expires 2026-12-17).
- `seed-reference`: 900 rows in the first minute (4 futures, 477 CW, 21 ETF, 398 stocks), the 0.9 × 1,000/h share was then used up; full run ≈ 2,020 requests across three hourly windows ≈ 2 h.
- Stream limits (verified live): 200 (channel, symbol) pairs per connection, 10 connections, 8 h per connection, no wildcards for this tier; server ping then silence for 15 min without closing (silence on the socket is not liveness).
- Tests at `69ca36a`: unit 693, `db or redis` 124 (+1 skipped); live handshake test passed, live data test skipped (no session).

## Deviations and rulings

- **P2.0 only partial at S4 close:** live trade, `ts` lag, side, session-event and mid-session disconnect items were "pending live" in the spike notes; all but the mid-session disconnect were verified on 2026-11-30. technical-design §9 #1/#2 and architecture §5.7.1 were updated with the REST-based results (commit `1f96fca`); the live items still need a rerun on a trading day.
- **Standby is `rest_poll`, not SSI** (feasibility ruling); `replay` stays dev only.
- **CW ceil/floor:** the flat 7% ruling is superseded by `reference_prices` where rows exist; the fallback is approximate for CW.
- **Plan said `{BRONZE_DIR}/ticks/{src}/dt=…`; shipped `bronze/{src}/ticks/dt=…`** to follow architecture §5.3.
- Structured JSON logging (structlog) not adopted: stdlib `logging` until P8 observability.
- The unpushed migration `20261222000003` was edited in place (never applied outside this machine).
- The heartbeat ruling was reversed once (see failover row); the targeted fix was the only second fix wave.

## Not done / deferred

- **Live verification:** done on 2026-11-30 except a mid-session disconnect (none happened), whether the server batches above 100 messages/s at ATC, source→browser latency on live data, and `rest_poll` freshness (no failover). Follow-ups: map the HNX PLO phase (14:45–15:00) to its own phase instead of `CONT`; on `DnseStreamAuthError` retry after the clock settles (or exit so the container restarts) instead of leaving the `dnse` source crashed; `rest_poll` standby spent the shared hourly DNSE trades budget three times without a failover.
- **P2.11** RAM re-measure and the ingestor throughput under real load (P2d).
- **P8 deploy:** per-process (not per-key) quota guard; run the ingestor and seed jobs at fixed hours; `ingest` start-up seeding after ~20:00 labels next-session values with today's date (run seed 00:00–15:00 or pass the next trading date; manual runs should pass `--date`); SIGTERM handling beyond `init: true`; no `realtime:down` script; a missing replay dir is created root-owned; no `XAUTOCLAIM` for dead consumers; SSI adapter on a fixed-IP VPS; R2 upload; structlog.
- **VN30F1M is resolved once when the ingestor starts:** restart it after the monthly roll (the log prints the resolved code); daily re-resolve deferred. Third-Thursday ignores holidays; the KRX year letter beyond `H` (2027) is unverified.
- Minors: one DNSE shard down is hidden by the others' ticks (per-shard health; the S4 universe fits one shard); backfill blocks the frame pump; index volume is 0 on the first snapshot after a mid-day start; a revision republishes `closed=true` repeatedly (burst on backfill); restart loses the late-tick window of the previous minute; `Coalescer` map unbounded; blocking XADD/calendar read on the event loop; auto session mode with mixed markets picks hose (pass `--session`); dedupe drops a genuine same-key repeat within 10 s after a switch; `CachedTradingCalendar._known` unbounded; `marketdata/bus.py` imports `realtime/seq_marks` (layering); duplicate Session vs Phase enum and awkward `RootModel` names in `_generated.py`; pydantic strict accepts NaN `chgPct` (producer emits finite, `ref = 0` → 0.0); the pre-existing `md:ticks` dev backlog (`XTRIM md:ticks MAXLEN 0`).

## Key gotchas

- **Migrate dev:** `pnpm db:migrate` for `20261222000001…3` and `20261223000001` (the dev DB was found unmigrated once); regenerate `db/schema.sql` from a fresh empty DB.
- **Restart the ingestor after the VN30F1M roll** and after changing the symbol set.
- Replay demo: `ingest --primary replay` plus `process --clock replay`; VN replays need `--replay-market HOSE`. A processor on the live clock ignores replay time.
- `seed-reference` quota is per key and shared with every DNSE caller (nightly jobs, rest_poll); a full run takes ~2 h, so schedule it at 06:00, not at open. A run already in progress keeps old code after a fix.
- The live test (`-m live`) skips outside 09:20–11:25 / 13:05–14:25 VN and on weekdays without a session; in CONT it fails on mapping errors.
- Futures symbols are KRX codes in `instruments` and on the trade channel, but `VN30F1M` in `/price/ohlc?type=DERIVATIVE` and in the web; secdef rejects `VN30F1M`.
- Python `data/` type-check is `uv run mypy src` (tests have pre-existing mypy errors).

## Amendment — Plan B: realtime for HNX and UPCoM (F-02, 2026-12-04)

**Status:** Code and synthetic scale tests complete on `feat/realtime-all-exchanges` (`4bf1b9e`, `9fd6e51`, `9f1524d`, `6a81939`, review follow-ups `6190091`..`3f45b51`); **AT "HNX/UPCoM có tick thật" remains `🟡` (chưa kiểm live)** until the operator completes one live session following [`docs/agent-playbook/live-trial-all-exchanges.md`](../../agent-playbook/live-trial-all-exchanges.md). Source plan: `docs/superpowers/plans/2026-12-04-realtime-all-exchanges.md`.

### Shipped code & tests

- **Universe CLI (`4bf1b9e`):** `data/src/gemtrade_data/realtime/universe.py` (`EXCHANGES`, `CONTINUOUS_FUTURES_ALIASES`, `VN30_FUTURE_LIKE_PATTERN`, `validate_exchanges`, `load_universe`, `check_budget`) and `gemtrade-data universe [--exchanges HOSE,HNX,UPCOM]` in `data/src/gemtrade_data/cli.py`. Budget check reads `MAX_PAIRS_PER_CONNECTION`, `MAX_CONNECTIONS` (`dnse_stream.py`) and `len(SESSION_MARKETS)` (`dnse_messages.py`). Tests: `data/tests/test_universe.py`.
- **Standby subset (`9fd6e51`):** `ingest --standby-symbols` in `data/src/gemtrade_data/cli.py` (`VnMarket.standby_symbols`, `resolve_standby_symbols`, `_ingest_specs`, `_build_vn_source`, `VnContext.load_market`) and `RestPollSource.symbols` / `interval_s` in `data/src/gemtrade_data/realtime/rest_poll.py`. Rejected unless `--standby rest_poll`; subset validated against `--symbols`; aliases resolved via `resolve_aliases` without re-calling `alias_resolver.resolve()`; daily rollover still calls `subscribe`/`unsubscribe` on both sources. Tests: `data/tests/test_ingest_cli.py`, `data/tests/test_ingest_alias_roll.py`.
- **Bounded startup reference seed (`9f1524d`):** `load_vn_market` calls `seed_missing_references(settings, market.standby_symbols)` and prints `ingest: seed-reference skipped for <n> symbols outside --standby-symbols; the 06:00 job covers them` to `stderr` when `skipped > 0`. Tests: `data/tests/test_ingest_cli.py`.
- **Synthetic full-market scale test (`6a81939`):** `data/tests/test_stream_scale.py` verifies 1,549 symbols (4 indices + 4 futures + 434 HOSE + 299 HNX + 808 UPCoM) + 4 session channels → 8 shards (each ≤ 200 pairs, session channels & HOSE in early shards), full reconnect `_backfill` calling `history.trades` once per trade symbol, and budget exhaustion logging `gap stays open` while the stream continues pumping ticks. No full-market processor throughput benchmark exists in `data/tests/` (only `test_alert_engine_perf.py`), so processor throughput at 1,549 symbols is **chưa đo** until the live trial.
- **Operator runbook:** `docs/agent-playbook/live-trial-all-exchanges.md` (pre-open `reference_prices` check, `universe` + `REALTIME_INGEST_ARGS`, 09:15/10:00/14:45 measurements, abort criteria, HOSE rollback, post-session 1m vs 1d volume and HNX/UPCoM phase checks).

### Plan B rulings (matching plan numbering 1–6)

| # | Ruling | Final status |
|---|---|---|
| 1 | Priority order: indices → VN30 futures (`41I1%`) → HOSE (stock, ETF) → HNX → UPCoM; `plan_shards` preserves order so HOSE lands in the earliest shards. | **Kept & shipped** (`universe.py`, `test_universe.py`, `test_stream_scale.py`). |
| 2 | Exclude CW and any instrument with `status <> 'listed'`. | **Kept & shipped** (`universe.py`, `test_excludes_warrants_and_delisted`). |
| 3 | Do not change `POLL_SHARE`, DNSE quotas, `MAX_PAIRS_PER_CONNECTION`/`MAX_CONNECTIONS`, or Valkey `maxmemory`; report capacity breaches instead of auto-expanding. | **Kept & shipped** (`check_budget` raises `ValueError`; all limits unchanged). |
| 4 | Without `--standby-symbols`, ingestor behavior is identical to before. | **Kept & shipped** (`VnMarket.standby_symbols` defaults to `symbols`; verified by `test_standby_defaults_to_all_symbols` and `test_startup_seeds_everything_without_a_subset`). |
| 5 | Symbols outside `--standby-symbols` receive no new ticks during failover to `rest_poll` until `dnse` primary reconnects and backfills them; accepted and documented in SRS. | **Kept & documented** (`docs/srs/03-realtime.md`). |
| 6 | No live execution, no starting/stopping the live stack, and no edits to `docs/superpowers/plans/2026-11-30-live-day/`; the operator runs one live trial. | **Kept** (runbook in `docs/agent-playbook/live-trial-all-exchanges.md`; AT "HNX/UPCoM có tick thật" stays `🟡` chưa kiểm live). |

### Review follow-ups (2026-12-04)

- **Indices limited to what DNSE serves (`6190091`):** `load_universe` selects only `kind = 'index'` rows whose symbol is a key of `INDEX_SYMBOLS` (`adapters/dnse_source.py`), so a new index row in `instruments` cannot subscribe a channel DNSE does not serve. Test: `test_excludes_unknown_listed_index` in `data/tests/test_universe.py`.
- **One symbol parser (`861dabe`):** `--symbols` and `--standby-symbols` both go through `_parse_symbols` in `cli.py` (strip, uppercase, drop empty items), so lowercase input no longer trips the subset check. Binance pairs stay valid because `BinanceSource` lowercases them for its stream URL. Tests: `test_symbols_and_standby_symbols_share_normaliser`, `test_binance_symbols_normalised_without_breaking_stream_url`.
- **A single shard dropping does not fail over (`3c981a2`):** with 8 shards, the other shards' messages clear the primary's disconnect flag, so only the dropped shard's symbols go quiet until it reconnects and backfills. Pinned at controller level by `test_single_shard_disconnect_does_not_failover_while_other_shards_deliver_messages` in `data/tests/test_failover.py`. Not exercised end to end; the runbook asks the operator to watch for it.
- **Runbook prerequisite (`3f45b51`):** the trial needs the stack upgraded first (merge, `pnpm db:migrate` for S7, one HOSE-only session on the new code), because the S6 ingestor in `.worktrees/main-live` rejects `--standby-symbols` at startup. Rollback to HOSE stays on the upgraded code.
