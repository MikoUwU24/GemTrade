# P0 historical source: SSI FastConnect Data

Source facts used by `data/src/gemtrade_data/adapters/ssi_*.py` (read from guide.ssi.com.vn on 2026-11-21). vnstock was removed from PyPI, so SSI replaces it.

SSI is now the fallback source (ADR-19; DNSE is the default). Its live checklist below is optional for closing P0.

## Facts used

- Token: `POST {base}/api/v2/Market/AccessToken`, JSON `{"consumerID", "consumerSecret"}`, token at `data.accessToken`. Default base `https://fc-data.ssi.com.vn`.
- `GET /api/v2/Market/DailyOhlc?symbol&fromDate=dd/mm/yyyy&toDate&pageIndex&pageSize&ascending=true`; `pageSize` in {10,20,50,100,1000}, `pageIndex` in [1,10].
- `GET /api/v2/Market/SecuritiesDetails?market=HOSE|HNX|UPCOM|DER&pageIndex&pageSize`; nested list under `RepeatedInfo` (docs table says `repeatedinfoList`; both accepted). `SecType`: ST/S stock, EF ETF, CW, FU, BO, OF, MF.
- Envelope `{data, message, status, totalRecord}`; `status` is sometimes `200`, sometimes `"Success"`. Numbers may be strings.
- Index symbols at SSI: `VNIndex`, `VN30`, `HNXIndex`, `UpcomIndex` (mapped from internal `VNINDEX` etc.).
- Quota error message: `"API calls quota exceeded! ..."`.
- The client splits ranges into windows of at most 365 days (about 250 sessions, under one 1000-row page).

## Not yet verified (no API key at time of writing)

1. Token header: `Authorization: Bearer <token>` is taken from the sample client; the docs do not state it.
2. Price unit: stocks assumed full VND (e.g. 28600), indices in points with decimals.
3. Whether indices are served through `DailyOhlc`.
4. Maximum date range per request.
5. Real rate limit (unpublished); `SOURCE_DELAY_SEC` defaults to 1.0.
6. `SecuritiesDetails` market `DER` and CW/futures handling (deferred to P2).
7. Volume field: the parser reads `Volume`; confirm against a real response (`TotalMatchVol` also exists).
8. `totalRecord` semantics on `SecuritiesDetails`: it may count nested `RepeatedInfo` securities rather than wrapper items. `get_all_pages` therefore also treats a page shorter than 1000 items as the last page; confirm paging behaviour live.

## Live test checklist

1. Register a fixed IP with SSI and obtain ConsumerID/Secret.
2. `cp infra/.env.example infra/.env` and set `SSI_CONSUMER_ID` and `SSI_CONSUMER_SECRET`. The CLI does not load the file itself; pass it with `uv run --env-file ../infra/.env` from `data/`.
3. `cd data && uv run --env-file ../infra/.env pytest -m live tests/test_ssi_source.py -v`.
4. Check `close > 1000` passes (confirms VND units), then resolve items 1 to 7 above and update this note.
5. BLOCKING: confirm `DailyOhlc?symbol=VNIndex` returns index bars (open item 3). Run `uv run --env-file ../infra/.env gemtrade-data build-calendar --start 2024-01-01` and check it writes sessions. `build-calendar` fetches VNINDEX through `DailyOhlc`; if SSI serves indices only via the `DailyIndex` endpoint, P0 is not done until an index path via `DailyIndex` is added. Do not mark P0 complete before this passes.
6. Save one real response per symbol over the fixtures if the shapes differ.
