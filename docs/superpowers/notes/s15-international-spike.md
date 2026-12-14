# S15 spike P9.0: international sources for the US market (F-31)

Date: 2026-12-12 (Saturday; markets closed). Scope: what S15 (P9.0 + P9.1, US only) needs. Builds on `international-market-sources.md` (spike of 2026-11-23). Labels: [live] called today · [V] vendor docs read earlier · [prior] spike 2026-11-23 · ⚠ unverified.

Scripts and raw output: `docs/superpowers/notes/s15-spike-raw/` in the main checkout (copy into the branch with the note in Task 1): `yahoo_probe.py/.json`, `yahoo_rate.py/.json`.

## Yahoo chart API (`query1.finance.yahoo.com/v8/finance/chart/{symbol}`) [live]

- No key, no crumb needed for `chart`. Plain `httpx` works; `yfinance` is not required.
- Symbols: US has **no suffix** (`AAPL`); class shares use `-` (`BRK-B`). Our keys are `AAPL.US`, `BRK.B.US` → the adapter maps `X.Y.US` → `X-Y` (split the market suffix on the last dot first).
- `meta`: `currency` (`USD`, `EUR`, `GBp`, `JPY`), `exchangeName` (`NMS` = Nasdaq GS, `NYQ` = NYSE), `exchangeTimezoneName` (`America/New_York`), `priceHint`, `currentTradingPeriod.regular` {start, end, gmtoffset}.
- 15 m bars for 5 days: 131 bars for a US symbol (26 per day + partial), last bar stamped 21:00 UTC = 16:00 ET (bar start of the closing print). 1 m bars for 1 day: 391 for AAPL (390 minutes + close print).
- Index `^GSPC` (S&P 500) works with the same endpoint, `currency` USD.
- FX: `EURUSD=X`, `GBPUSD=X`, `JPY=X` (USDJPY) give 15 m bars around the clock on weekdays (480 bars over 5 days); last bar Friday 23:45 UTC. Close can be `null` in the last bar → take the last non-null close.
- Events with `events=div,splits` on `1d`/`10y`: splits carry `numerator`/`denominator`/`date` (AAPL 4:1 2020, NVDA 4:1 2021 and 10:1 2024); dividends carry **only `amount` and ex-date** (`date`), **no payment date** → BR-195 needs the "ex-date + N days" fallback for every Yahoo dividend.
- `adjclose` is present on daily bars; `auto_adjust=False` semantics are the default of the raw API (OHLC are unadjusted except Yahoo's split adjustment of history — [prior] spike matched AAPL bars to Twelve Data).
- Multi-symbol `v8/finance/spark` accepts **≤ 20 symbols** per call (30 → 400 "Number of symbols needs to be less than or equal to 20"), but returns **close only** (no open/high/low/volume) → unusable for matching; usable only as a cheap freshness probe.
- Burst: 30 sequential `chart` calls in 5.3 s, all 200. ⚠ Not a proof for ~520 symbols every 15 min (one call per symbol ≈ 0.6 req/s sustained); measure on a trading day with pacing and back-off.
- **Not measured (markets closed):** real delay of the 15 m bars during a US session. Must be measured on the first trading day (Monday) before trusting "~15 min".

## Alpaca paper key, market data REST [live 2026-12-12]

Script `alpaca_probe.py/.json` (same folder). Key in `infra/.env` (`ALPACA_API_KEY`/`ALPACA_API_SECRET`), headers `APCA-API-KEY-ID`/`APCA-API-SECRET-KEY`, host `data.alpaca.markets/v2`.

- `GET /stocks/bars?feed=iex&timeframe=1Min` for 2026-12-11: AAPL 390 bars, BRK.B 317 bars (minutes without an IEX trade have **no bar**, so the matcher must treat missing minutes as "no volume", BR-187). Bar fields `t o h l c v n vw`, `t` = minute start in UTC. Alpaca keeps the dot in class shares: `BRK.B`.
- `feed=sip` daily bar for the previous day works on the free plan (history older than 15 minutes is allowed): AAPL volume 41,435,669.
- `GET /stocks/snapshots?feed=iex` returns `dailyBar, latestQuote, latestTrade, minuteBar, prevDailyBar`.
- **IEX factor, measured:** AAPL IEX minute volume sum 1,319,378 vs SIP day 41,435,669 = 3.18 %, so factor ≈ 31. One symbol and one day only; recompute nightly per symbol from SIP daily ÷ IEX sum.
- Stream not tested (Saturday). Test on Monday 21:30–04:00 VN time.

## Alpaca (docs) [V] ⚠

- Free plan "Basic": realtime **IEX** WebSocket (`wss://stream.data.alpaca.markets/v2/iex`), limit 30 symbols on the free stream (the reason for BR-173's ≤ 30), REST 200 requests/min; SIP data only after a 15-minute delay.
- Bars stream (`b`) gives 1-minute IEX bars; trades (`t`) and quotes (`q`) also exist. We only need minute bars for matching and a last price for display.
- Terms: showing data to other users needs 30 days' notice and written consent; owner accepted the risk (§18.11).
- Everything above is unverified until the owner creates a paper key (`ALPACA_API_KEY`/`ALPACA_API_SECRET` in `infra/.env`).

## IEX volume factor (BR-185) ⚠

- Official market-share pages could not be fetched today (Cboe refused, IEX 404, Nasdaq redirect). Public figures in recent years put IEX at roughly 2–3 % of consolidated US volume → factor ≈ 30–50. Ship as configuration with a conservative default (the matcher cap is `min(10 % × IEX volume × factor, …)`), and recalibrate from Yahoo's full daily volume vs summed IEX minute volume once Alpaca runs.

## Exchange calendar (BR-177) [live]

- `exchange_calendars` 4.13.4 (Apache-2.0; pulls pandas, numpy, toolz, tzdata, pyluach, korean_lunar_calendar): XNYS sessions to 2027-12-10 only (one year ahead), early closes 2026-11-27, 2026-12-24, 2027-11-26 (13:00 ET), 2027 holidays listed correctly.
- **Early closes matter**: the session table must store per-day open/close, not a fixed 16:00.
- Alternative without a new dependency: a small seed file of NYSE holidays and early closes (NYSE publishes three years ahead), refreshed by hand yearly.

## TSE tables, LSE, XETRA, Paris

- Out of S15 (P9.2, S16). JPX pages refused automated fetches (403); get the tick-size and price-limit tables in S16.
- Already confirmed: LSE in `GBp` (pence); EU/LSE 15 m bars end 16:30 UTC.

## Consequences for the S15 design

1. US delayed prices from Yahoo `chart` per symbol, 15 m bars, paced; realtime basket from Alpaca IEX minute bars (fixture-driven until the key exists).
2. Symbol mapping table (ours ↔ Yahoo ↔ Alpaca) is a first-class unit with tests (`BRK.B.US` ↔ `BRK-B` ↔ `BRK.B`).
3. FX from Yahoo 15 m bars: the "next rate update after the order" (BR-189) happens within 15 minutes on weekdays; weekends cancel after 60 minutes as specified.
4. Dividends need the ex-date + N fallback by default (no payment date from Yahoo).
5. Session table per day with early closes.
6. Delay measurement and Alpaca verification are owner follow-ups on a trading day.

## Live checks

Owner-only. The agent does not run these (lessons A): every row below stays "chưa kiểm" until the owner fills it in. File: `data/tests/live/test_us_sources_live.py` (marker `live`, excluded from `pnpm test` and CI by `addopts = "-m 'not live'"`).

Preconditions: export `ALPACA_API_KEY` / `ALPACA_API_SECRET` from `infra/.env` (Alpaca tests skip without them; Yahoo tests need no key). The stream and delay checks also skip unless the US regular session is open, 09:35-15:55 ET = 21:35-03:55 VN in winter (US standard time), 20:35-02:55 VN in summer (US daylight time), on a weekday that is not a US holiday. Stop any running `ingestor --alpaca` first: the free plan allows one stream connection and a second one gets error 406.

```
uv --project data run pytest -m live data/tests/live/test_us_sources_live.py -s -k stream          # in session
uv --project data run pytest -m live data/tests/live/test_us_sources_live.py -s -k "delay"          # in session
uv --project data run pytest -m live data/tests/live/test_us_sources_live.py -s -k "rest or dotted or factor"
uv --project data run pytest -m live data/tests/live/test_us_sources_live.py -s -k yahoo
```

| Check | Command filter | What it proves | Result | Date | Status |
|---|---|---|---|---|---|
| Stream | `-k stream` | auth, subscribe to AAPL and MSFT, at least 1 `b` bar within 3 min; bar has `T,S,o,h,l,c,v,t`, trades have `T,S,p,s,t`, bar time is a minute start and recent. Verifies the "unverified live" `stream_*.jsonl` fixtures | | | chưa kiểm |
| REST SIP 15Min x 100 | `-k rest` | 100 symbols in one `bars()` call, at least 2 HTTP pages (pagination observed), at least 95 symbols with ordered, de-duplicated bars | | | chưa kiểm |
| Dotted symbol | `-k dotted` | `BRK.B.US` maps to Alpaca `BRK.B` (bars returned) and to Yahoo `BRK-B` | | | chưa kiểm |
| IEX factor | `-k factor` | per-symbol SIP daily volume / sum of IEX 1Min volume for 5 symbols on the previous day, printed and bounded 5..200 (input for BR-185; spike measured about 31 for AAPL) | | | chưa kiểm |
| SIP delay | `-k delay` | latest 15Min SIP bar closes 0-45 min before now (request end is now minus 16 min, the free-plan limit) | | | chưa kiểm |
| Yahoo FX | `-k yahoo_fx` | `EURUSD=X`, `GBPUSD=X`, `JPY=X` return 15m closes in a sane range, last one at most 4 days old | | | chưa kiểm |
| Yahoo `^GSPC` | `-k yahoo_sp500` | daily closes, `America/New_York` exchange time zone, `BRK-B` resolves | | | chưa kiểm |
