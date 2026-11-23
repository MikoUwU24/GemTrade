# P0 historical source: DNSE LightSpeed REST

Source facts used by `data/src/gemtrade_data/adapters/dnse_*.py`. DNSE is the default historical source (ADR-19); SSI FastConnect is the fallback (`HISTORICAL_SOURCE=ssi` or `--source ssi`).

Sources:
- https://developers.dnse.com.vn/docs/guide/intro/authentication/
- https://developers.dnse.com.vn/docs/guide/ratelimits/
- https://developers.dnse.com.vn/docs/guide/error_codes/
- https://github.com/dnse-tech/openapi-sdk (`spec/dnse-openapi-2026-09-15.yaml`, `python/dnse/api/common.py`)

## Facts used

- Base URL `https://openapi.dnse.com.vn`. No IP whitelist. Market data needs only API key + secret.
- Headers on every request: `x-api-key`, a date header (RFC 1123 UTC, e.g. `Fri, 15 May 2026 07:11:30 +0000`), `X-Signature`, `version: 2026-07-23`.
- Date header name: docs and SDK default use `Date`; the spec lists `X-Aux-Date`. Configurable via `DNSE_DATE_HEADER` (default `Date`). The name is part of the signature.
- Signing string (lines joined by `\n`, no trailing newline; method lowercase; path without query string; header name lowercase):
  ```
  (request-target): get /price/ohlc
  date: Fri, 15 May 2026 07:11:30 +0000
  nonce: c9a8f88b472c9721fde161e0d89df8cc
  ```
  HMAC-SHA256 keyed by the secret (UTF-8), standard Base64, then percent-encode everything (`quote(b64, safe="")`).
- `X-Signature`: `Signature keyId="<key>",algorithm="hmac-sha256",headers="(request-target) <date header lowercase>",signature="<encoded>",nonce="<nonce>"`. Nonce is `uuid4().hex`, fresh per request. The server rejects a Date more than 1 minute off.
- Test vectors (secret `test-secret`, GET `/price/ohlc`, the date and nonce above): header `Date` gives `iQVEqw2fdWFK61Tq45tBUebaLwunpSQZI7yoPg8zu5M%3D`; header `X-Aux-Date` gives `5yJIVyirs8ORse4TWIvqEzu%2BByBICi3CsU6L9ujr1Co%3D`.
- `GET /price/ohlc?symbol=&type=STOCK|DERIVATIVE|INDEX&resolution=1D&from=<epoch s>&to=<epoch s>` returns `{"t","o","h","l","c","v","nextTime"}` as parallel arrays. Stock prices are in thousands of VND (spec example ACB `23.8`). `nextTime` is the timestamp of the next bar when the data is not enough to satisfy the request; 0 if no more data.
- `GET /market/instruments?marketId=STO|STX|UPX&securityGroupId=ST|EF&limit=&page=` (page 1-based) returns `{"data":[{"symbol","marketId","securityGroupId","symbolType","listedDate","shortName","name","indexName"}],"total","page","pageSize"}`.
- Limits: OHLC 50,000/hour and 100,000/day; instruments 1,000/hour. 429 body `{"error":"Rate Limit Exceeded"}`. Quota exhaustion is HTTP 403 `{"status":"error","message":"Quota exceeded","code":"OA-401"}`. 401 `OA-401` is a bad key; 400 `OA-400` is a bad signature or date. Error bodies may omit any of `code`, `message`, `error`.
- Index symbol codes for `/price/ohlc` are not documented. Mapping used: VNINDEX to VNINDEX, VN30 to VN30, HNXINDEX to HNX, UPCOMINDEX to UPCOM (verified live 2026-11-23; `HNXINDEX` and `UPCOMINDEX` themselves return 400 `invalid symbol`).

## Live answers (2026-11-23)

Checked with a real key against `openapi.dnse.com.vn`.

- **Date header:** both `Date` and `X-Aux-Date` are accepted. Default stays `Date`.
- **Price unit:** stock, ETF and CW prices are thousands of VND (FPT `45`, ACB `19.6`, CW CACB2515 `0.1` on 2026-11-20). Indices and futures are points (VNINDEX `1710.72`, VN30F1M `1818`). `PRICE_UNIT` is correct.
- **Prices are adjusted for corporate actions.** FPT closes at `6.66` on 2015-01-05, while the real FPT price then was several times higher. No query parameter turns adjustment off (`adjusted`, `adjust`, `isAdjusted`, `adjustment` are ignored). Volume looks adjusted too. See "Adjusted prices" below.
- **Index codes:** `VNINDEX`, `VN30`, `HNX`, `HNX30`, `UPCOM` work with `type=INDEX`.
- **`nextTime`:** always `0` in every probe. One request for FPT 2015-01-01..2026-11-23 returned all 2,966 bars, so a 365-day window never needs paging.
- **History depth:** stocks start 2012-03-20 (FPT; nothing for 2000-2011). VNINDEX starts 2000-07-28 (value `100`).
- **Before listing:** a window before a symbol's listing date returns empty arrays and `nextTime: 0` (VCK, 2015). The adapter maps this to zero bars.
- **Unknown symbol:** HTTP 400 `{"code":"BAD_REQUEST","message":"invalid symbol"}`. The client now raises `SourceSymbolError`, so only that symbol fails and the run goes on (`partial`).
- **CW and futures:** `securityGroupId=EW` lists covered warrants (477 on HOSE); `CW` is rejected with 400. `type=DERIVATIVE` works with `VN30F1M`; the KRX code `41I1G2000` returns `invalid symbol`.
- **Instruments:** HOSE 412 stocks + 21 ETFs, HNX 299, UPCOM 808. `seed-instruments` wrote 1,544 rows including 4 indices.

## Adjusted prices

DNSE gives only back-adjusted daily history. Recent bars equal the traded price; older bars shift every time a dividend or bonus issue happens. Consequences:

- Charts look right (adjusted is what TradingView-style charts show by default).
- `ohlcv_1d` is not a raw-price archive. Bronze files keep each day's snapshot, so the adjustment at any date can be rebuilt by comparing runs.
- After a corporate action, rows already stored for that symbol are stale. `refresh-daily` detects this by exact `close` comparison on days before the run date, records a row in `adjustment_events` and refetches the full history of that symbol.
- Decision: show adjusted prices only. Raw prices are kept only from 2026-11-23, one bar per run date in `ohlcv_1d_raw` (runs after 15:30 VN only). Raw prices before that date cannot come from DNSE.
- `refresh-daily` must be scheduled after 15:30 VN. A run before 15:30 upserts the still-forming bar; without a post-close run the next day's run sees a changed close and records a spurious event (self-healing via the full refetch).

First real run (dev DB, 2026-11-23 17:28 VN, all 1,544 instruments): job `refresh_daily` `success`, 1,621 s (about 27 min), 1,540 symbols ok, 0 failed, 4 empty (CNA, EGL, TBW, UTT), 9,775 bars written, 2,996 quality warnings and 0 errors, `adjusted` none. `ohlcv_1d_raw` for 2026-11-23: 868 rows. `adjustment_events`: empty (no re-adjustment since the backfill).

| symbol | detected_on | ref_date | old_close | new_close | factor |
|---|---|---|---|---|---|
| (none) | | | | | |

Immediate rerun restricted to 20 symbols (18 ok, CNA and EGL empty): `raw_captured` 0, 126 bars rewritten, `ohlcv_1d_raw` still 868, `adjustment_events` still 0.

## Live checklist

1. Open a DNSE account and create a LightSpeed API key (entradex.dnse.com.vn, Thông tin tài khoản, LightSpeed API). Store the key and secret.
2. `cp infra/.env.example infra/.env`; set `DNSE_API_KEY` and `DNSE_API_SECRET`.
3. From `data/`: `uv run --env-file ../infra/.env pytest -m live tests/test_dnse_source.py -v`. If every call fails with 400/401, try `DNSE_DATE_HEADER=X-Aux-Date` and check the system clock.
4. **Blocking:** `uv run --env-file ../infra/.env gemtrade-data seed-instruments`, then `... build-calendar --start 2024-01-01`, must succeed (VNINDEX via `type=INDEX`).
5. Record answers to the open questions in this note; save one real response per endpoint over the fixtures if shapes differ.
6. Find the earliest available daily bar (`ingest-daily --symbols FPT --start 2010-01-01`) and record it.
7. Run `ingest-daily --symbols <a 2020s IPO> --start 2015-01-01` and the same with an unknown symbol; record both responses (see open questions).
8. Fetch one full year for a liquid symbol: expect about 245-250 bars with the first bar in early January. Fewer bars or a late first bar means silent truncation, since `nextTime` is only followed forward.

## Live run results (2026-11-23)

Steps 1-8 done. Results:

- Live tests: 3/3 pass with `DNSE_DATE_HEADER=Date`.
- `seed-instruments`: 1,544 rows. `build-calendar --start 2012-01-01`: 247-252 trading days per year. Index-only calendars were wrong: VNINDEX misses 2024-08-12 and ~30 sessions in 2020-2021 (2020-05-12, 2021-01-21..02-04, ...), VN30 misses 2025-04-03, VN30 and HNX start mid-2020. The calendar now also uses FPT, VNM, SSI and ACB.
- `ingest-daily --start 2024-01-01`: 1,509 symbols, 687,721 bars, 0 failures, 0 quality errors. 35 UPCOM symbols returned no bars (no trades). About 328k `gap` warnings: DNSE emits no bar for a session without trades, which is common on UPCOM.
- Rerun of the same command: row count unchanged (687,721), job `success`.
- Duration: 12 min with `SOURCE_DELAY_SEC=0.2`, 31 min with the default 1.0. Rate limits were never hit.
- Earliest daily bar: FPT 2012-03-20; VNINDEX 2000-07-28.
- Full year 2025 for FPT: 249 bars, first 2025-01-02, last 2025-12-31 (no truncation).
- Unknown symbol `ZZZZZ`: HTTP 400 `invalid symbol` → `SourceSymbolError`. Pre-listing window (VCK 2015): empty arrays → zero bars.
- Inventory queries: `db/checks/p0-inventory.sql`.
