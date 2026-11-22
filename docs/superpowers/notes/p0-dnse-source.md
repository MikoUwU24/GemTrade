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
- Index symbol codes for `/price/ohlc` are not documented. Mapping used: VNINDEX to VNINDEX, VN30 to VN30, HNXINDEX to HNX, UPCOMINDEX to UPCOM (unverified).

## Open questions

- Which date header name does the live API accept (`Date` or `X-Aux-Date`)?
- Price unit: confirm stock prices are thousands of VND (`PRICE_UNIT`) and what unit indices use.
- Index symbol codes for `type=INDEX`.
- `nextTime` semantics: does it page long ranges, and does it ever repeat?
- Maximum bars per request.
- How far back daily history goes.
- What `/price/ohlc` returns for a window that ends before a symbol's listing date (empty arrays, `no_data`, or an error).
- What it returns for an unknown or delisted symbol. If it is a 4xx, the client treats it as an auth error and the whole run fails fast.
- Do `securityGroupId=EW` and `type=DERIVATIVE` give CW and futures (technical-design section 9, item 1)?

## Live checklist

1. Open a DNSE account and create a LightSpeed API key (entradex.dnse.com.vn, Thông tin tài khoản, LightSpeed API). Store the key and secret.
2. `cp infra/.env.example infra/.env`; set `DNSE_API_KEY` and `DNSE_API_SECRET`.
3. From `data/`: `uv run --env-file ../infra/.env pytest -m live tests/test_dnse_source.py -v`. If every call fails with 400/401, try `DNSE_DATE_HEADER=X-Aux-Date` and check the system clock.
4. **Blocking:** `uv run --env-file ../infra/.env gemtrade-data seed-instruments`, then `... build-calendar --start 2024-01-01`, must succeed (VNINDEX via `type=INDEX`).
5. Record answers to the open questions in this note; save one real response per endpoint over the fixtures if shapes differ.
6. Find the earliest available daily bar (`ingest-daily --symbols FPT --start 2010-01-01`) and record it.
7. Run `ingest-daily --symbols <a 2020s IPO> --start 2015-01-01` and the same with an unknown symbol; record both responses (see open questions).
8. Fetch one full year for a liquid symbol: expect about 245-250 bars with the first bar in early January. Fewer bars or a late first bar means silent truncation, since `nextTime` is only followed forward.
