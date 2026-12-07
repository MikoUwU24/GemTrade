# 02. Mặt phẳng dữ liệu (Python, `data/`)

Gói `gemtrade_data` (`data/src/gemtrade_data/`), lệnh `gemtrade-data` (`cli.py`). Phần realtime nằm ở [03](03-realtime.md).

## 1. Adapter nguồn lịch sử

Giao diện `HistoricalSource` (`adapters/base.py`): `list_instruments()`, `fetch_daily(symbol, start, end)`, `parse_daily(symbol, kind, records)`. Lỗi: `SourceUnavailable` (tạm thời, retry được), `SourceAuthError` (không retry), `SourceSymbolError` (chỉ mã đó hỏng). Chọn nguồn: `adapters/registry.py` (`SOURCE_BUILDERS`), theo `HISTORICAL_SOURCE` hoặc `--source` (đứng **trước** lệnh con).

| Nguồn | File | Ghi chú |
|---|---|---|
| DNSE LightSpeed (mặc định) | `adapters/dnse_source.py`, `dnse_client.py` | `SOURCE_NAME = "dnse_lightspeed"`; `OHLC_PATH = /price/ohlc`, `INSTRUMENTS_PATH = /market/instruments`; cửa sổ `WINDOW_DAYS = 365`; `MAX_REQUESTS_PER_WINDOW = 20`; timeout 30 s. `MARKET_EXCHANGES`: STO→HOSE, STX→HNX, UPX→UPCOM; `INDEX_SYMBOLS`: VNINDEX, VN30, HNXINDEX→HNX, UPCOMINDEX→UPCOM |
| SSI FastConnect (dự phòng) | `adapters/ssi_source.py`, `ssi_client.py` | `SOURCE_NAME = "ssi_fcdata"`; `DailyOhlc`, `SecuritiesDetails`; `PAGE_SIZE = 1000`, `MAX_PAGE_INDEX = 10`; trả số dạng chuỗi và ngày `dd/mm/yyyy` nên luôn qua `to_int_price` / `parse_vn_date` (`adapters/prices.py`) |
| Danh mục phái sinh | `adapters/dnse_catalog.py` | `PAGE_LIMIT = 500`, `MAX_PAGES = 20`; CW qua `securityGroupId=EW`, hợp đồng tương lai VN30 qua nhóm `FU` lọc tiền tố `41I1`, thành phần VN30 qua `indexName=VN30` |
| Sự kiện quyền | `adapters/dnse_events.py`, `adapters/corporate_events.py` | Đồng bộ nguồn tự động duy nhất DNSE (`/market/corporate-actions`) vào `corporate_action_observations` → đối chiếu vào `corporate_actions` (`single_source` tự áp dụng khi `source == primarySource`, `manual` từ CSV luôn thắng). Ruling (2026-11-29): DNSE là nguồn tự động duy nhất; `reconcile_corporate_actions` chỉ đọc quan sát `dnse` và `manual` (`RECONCILED_SOURCES`), nên `confirmed`/`conflict` cần hai nguồn không thủ công và chỉ xuất hiện trong test; CSV đè DNSE cho ra `manual`, không bao giờ `conflict`. CHECK của DB và enum contracts vẫn giữ `vnstock`/`confirmed`/`conflict` để tương thích migration; `CORPORATE.primarySource` chỉ nhận `"dnse"`. Hậu kiểm (`jobs/corporate_actions_postcheck.py`) dùng bước giá `tickSizes.stock|etf` theo `instruments.kind` của bộ quy tắc sàn có hiệu lực ngày GDKHQ, thiếu thì lỗi `LookupError`. `job_runs.detail.source_skipped` ghi số dòng DNSE không đọc được. (`vnstock` đã gỡ bỏ hoàn toàn ngày 2026-11-29 vì thực chất gọi lại DNSE và đến từ index đóng riêng.) |
| BCTC Vietcap (ADR-25) | `adapters/vietcap_financials.py` | Giao diện `FinancialsSource` (`statements`, `metrics`, `profile`), cài đặt `VietcapFinancials` gọi `DEFAULT_BASE_URL = "https://trading.vietcap.com.vn/api/iq-insight-service/v1/company"` không cần xác thực, giãn ≥ `DEFAULT_MIN_INTERVAL_S = 10.0` s giữa mọi lời gọi kể cả khi lỗi (`_wait_for_interval`). `metrics()` tải đủ 4 mẫu ngành theo `METRICS_ANCHOR_SYMBOLS = ("FPT", "VCB", "BVH", "SSI")` (giãn nhịp giữa từng mã neo, bỏ qua dòng tiêu đề có `field = null`, gộp và khử trùng theo `(statement, item_code)`). HTTP 404 (`HTTP_NOT_FOUND`) hoặc envelope `data` null/rỗng ném `SourceSymbolError` (lỗi riêng mã); lỗi mạng, 403/429/5xx, phản hồi không phải JSON (vd. Cloudflare HTML), hoặc `successful != true` ném `SourceUnavailable` |

**Quy đổi giá** (ADR-14): số nguyên theo `price_scale`. `PRICE_SCALE` (`adapters/prices.py`): stock/etf/cw = 0, future = 1, index = 2. DNSE trả giá cổ phiếu theo nghìn đồng: `PRICE_UNIT` (stock/etf/cw 1000, future/index 1); khối lượng giao dịch tính theo lô 10 cp: `VOLUME_UNIT` (stock/etf/cw 10, future/index 1), cả hai ở `adapters/dnse_source.py`. Làm tròn `ROUND_HALF_UP`.

## 2. Lệnh CLI

Thoát: 0 thành công, 1 lỗi (kể cả mọi mã đều lỗi), 2 một phần (`EXIT_*` trong `cli.py`). Mọi job ghi `job_runs` (`db/job_runs.py`: `running` → `success|partial|failed`; lỗi để lại phần đã commit).

| Lệnh | Việc | Job / `partition` trong `job_runs` |
|---|---|---|
| `seed-instruments` | Upsert `instruments` từ nguồn lịch sử | `seed_instruments` |
| `seed-derivatives [--cw-file CSV]` | CW và HĐTL VN30 từ DNSE; `cw_details` chỉ từ CSV thủ công (cột: `symbol, underlying, issuer, exercise_price, conversion_ratio, maturity_date, last_trading_date`; mẫu `data/seeds/cw_details.example.csv`) | `seed_derivatives` |
| `seed-groups` | Nhóm `VN30` và `CW:<underlying>` trong `instrument_groups` | `seed_groups` |
| `seed-reference [--symbols] [--date]` | `reference_prices` từ DNSE `/price/{symbol}/secdef` | `seed_reference` |
| `build-calendar --start [--end]` | Lịch giao dịch từ ngày có nến | `build_calendar` |
| `ingest-daily --start [--end --symbols --exchanges --incremental]` | Backfill nến ngày; `--end` mặc định hôm nay VN | `ingest_daily`, `partition = start..end` |
| `refresh-daily [--symbols --exchanges]` | Lệnh đêm: cửa sổ 10 ngày, phát hiện điều chỉnh | `refresh_daily`, `partition = ngày VN` |
| `compute-indicators [--symbols]` | `indicators_daily` mặc định (bao gồm cả HĐTL sau khi có nến ngày) | `compute_indicators`, `all` hoặc danh sách mã |
| `futures-daily-bars [--date]` | Tổng hợp nến ngày HĐTL vào `ohlcv_1d` từ `ohlcv_1m` (Ruling 9); `--date` mặc định hôm nay VN | `futures_daily_bars`, `partition = ngày VN` |
| `evaluate-alerts [--date]` | Đánh giá cảnh báo `1D` đang hoạt động theo nến `ohlcv_1d` của ngày (dùng chung `IndicatorBank`, `evaluate_condition`, `may_fire`); `--date` mặc định hôm nay VN | `alerts_1d`, `partition = ngày VN` |
| `import-corporate-actions --file CSV` | Nhập sự kiện quyền thủ công (`source=manual`) vào `corporate_actions` | `import_corporate_actions` |
| `corporate-actions sync\|postcheck [--date]` | Đồng bộ DNSE và đối chiếu (`jobs/corporate_actions.py`): `primarySource` đọc từ dòng `market_rule_sets` scope `CORPORATE` hiệu lực tại GDKHQ (thiếu → lỗi); sự kiện đã có journal `ca:` (kể cả khi áp dụng dở, `applied_at` còn NULL) không bị ghi đè, chỉ cảnh báo `changed_after_apply`. Post-check (`jobs/corporate_actions_postcheck.py`) xét mọi sự kiện `confirmed`/`manual`/`single_source` có GDKHQ trong 30 ngày, không chờ áp dụng, nên cổ tức tiền được kiểm tra trước ngày thanh toán (đối chiếu với `adjustment_events`) | `corporate_actions_sync`, `corporate_actions_postcheck` |
| `sync-financials [--max-symbols 250] [--symbols FPT,VCB]` | Nạp BCTC năm/quý và hồ sơ DN từ Vietcap vào `financial_items`, `financial_statements`, `company_profiles`, `financial_fetch_state` (`jobs/financials_sync.py`) | `sync_financials`, `partition = ngày VN` |
| `build-screener` | Chạy `dbt build --select +screener_snapshot+` dựng `gold.screener_snapshot` và `gold.screener_snapshot_history` (`jobs/screener_build.py`) | `screener_build`, `all` |
| `ingest`, `process`, `archive`, `md ...` | Realtime | xem [03](03-realtime.md) |

Ví dụ chạy: `cd data && uv run --env-file ../infra/.env gemtrade-data <lệnh>`.

### Quy tắc job

- **Chỉ stock/etf/index có lịch sử ngày** (`DAILY_HISTORY_KINDS`, `jobs/entrypoints.py`). Chỉ định CW/future vào `--symbols` bị từ chối.
- **Retry**: `fetch_with_retry` (`jobs/ingest_daily.py`) thử tối đa `max_retries = 3` lần, chờ `delay_sec * 2^attempt` khi `ConnectionError`; hết lượt trả `None` (mã đó vào `symbols_failed`); `SourceAuthError` không bị bắt.
- **Chất lượng nến** (`quality.py`): lỗi `non_positive_price`, `ohlc_order`, `negative_volume`, `duplicate` làm loại nến (`valid_bars`); cảnh báo `non_trading_day`, `gap` được giữ.
- **`refresh-daily`** (`jobs/refresh_daily.py`): `REFRESH_LOOKBACK_DAYS = 10`; so `close` các ngày trùng, khác nhau là điều chỉnh: ghi `adjustment_events`, tải lại toàn lịch sử mã đó từ `HISTORY_START = 2012-01-01`. Trước `RAW_CAPTURE_AFTER = 15:30` VN nến ngày chạy bị bỏ qua (chỉ lưu đến hôm trước); từ 15:30 thì lưu nến ngày chạy vào `ohlcv_1d_raw`. Mã mới: tải toàn lịch sử. Cần chạy `compute-indicators` khi có mã điều chỉnh (BR-21).
- **`seed-reference`** (`jobs/seed_reference.py`): thứ tự `SEEDED_KINDS = future, cw, etf, stock`, rồi HOSE, HNX, UPCOM; chỉ mã còn `listed` chưa có dòng của ngày; `FETCH_ATTEMPTS = 3` (lùi 2 s, 4 s, `RETRY_BASE_S = 2.0`); dùng tối đa `SEED_SHARE = 0.9` hạn mức secdef (1.000/giờ, 10.000/ngày, `realtime/dnse_budget.py`), hết thì ngủ đến giờ sau; commit từng dòng, dừng (giữ dòng đã ghi) khi lỗi auth/unavailable. Đầy đủ khoảng 2 giờ.
- **Danh mục phái sinh** (`jobs/derivatives_catalog.py`): `last_trading_date` HĐTL = thứ Năm thứ ba của tháng hợp đồng (`THURSDAY = 3`; mã KRX `^41I1<chữ năm><tháng 1-9,A,B,C>000`, `FIRST_YEAR_LETTER_YEAR = 2020`), `multiplier = VN30_MULTIPLIER = 100000`, `VN30_SIZE = 30`; hết hạn khi `last_trading_date < hôm nay` (giữ dòng, `status = expired`); CW biến mất khỏi danh sách EW không rỗng và không có `cw_details` thì `delisted` (BR-12). Danh sách VN30 rỗng không được xoá nhóm.
- **Nến ngày phái sinh** (`jobs/futures_daily_bars.py`, `build_futures_daily_bars`, S7 Ruling 9): tổng hợp `ohlcv_1m` (`first(open, ts)`, `max(high)`, `min(low)`, `last(close, ts)` gồm cả khớp ATC, `sum(volume)`) lọc theo `(ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = trading_date`, upsert vào `ohlcv_1d` với `source = "ohlcv_1m"`. Bỏ qua (trả 0, không ghi) nếu `trading_calendar.is_trading_day` sai hoặc không có dòng. Hợp đồng chưa hết hạn (`status != 'expired'`) không có nến 1m được ghi vào `without_bars` kèm cảnh báo.
- **Cảnh báo ngày & dọn dẹp cảnh báo** (`jobs/alerts_daily.py`): `evaluate_daily_alerts` đọc cảnh báo `1D` `active` qua `AlertStore.load_active("1D")` (`PgAlertStore`), tải tối đa `MAX_DAILY_BARS = 600` nến `ohlcv_1d` đến `trading_date` (không bao giờ ít hơn `warmup + 2` của chỉ báo lớn nhất, để `crosses_*` trên `ema(200)` vẫn có giá trị trước) (chỉ đánh giá khi có nến đúng `trading_date`, thiếu thì bỏ qua kèm cảnh báo và ghi vào `skipped_missing_bar`), dùng chung `IndicatorBank` / `evaluate_condition` / `may_fire` với động cơ `1m`, ghi nguyên tử qua `PgAlertStore.record_firing` (`bar_ts` = 00:00 giờ VN; cảnh báo đã `paused`/xoá trả `FiringOutcome("inactive")`, không ghi gì), và phát sự kiện `user:{user_id}` sau commit. `run_alert_housekeeping` chuyển cảnh báo `active`/`paused` có `expires_at <= now` sang `expired` (`alert_expired`, `dedupe_key = alert-expired:{id}`) và cảnh báo `active`/`paused` trên mã `expired`/`delisted` sang `instrument_inactive` (`alert_disabled`, `dedupe_key = alert-disabled:{id}`), sau commit phát `AlertChangeEvent` lên `ALERTS_CHANGED_CHANNEL` (từ `gemtrade_data.contracts`, sinh từ `packages/contracts`) và `user:{user_id}`; chạy lại 100% idempotent.
- **Báo cáo tài chính Vietcap** (`jobs/financials_sync.py`, `fundamentals/normalize.py`, migration `db/migrations/20270308000001_financial_statements.sql`, ADR-25, BR-82):
  - **Bảng**: `financial_items(statement, item_code, title_vi, title_en, level, parent)` (upsert một lần đầu lượt từ `metrics()`), `financial_statements(symbol, period_type, fiscal_year, fiscal_quarter, statement, item_code, value, public_date, source_updated_at, ingested_at)` (giá trị `numeric` nguyên đơn vị VND, không làm tròn; bỏ qua cả giá trị `null` lẫn `0` — quy ước **"ô không có = 0"**; `fiscal_quarter = 0` khi `year`, `1..4` khi `quarter`), `company_profiles(symbol, company_type, issue_shares, name_vi, industry, source, updated_at)`, `financial_fetch_state(symbol, status, fetched_at, latest_period, attempts, error)` (`status` và `fetched_at` cho phép NULL đại diện cho mã chưa từng tải).
  - **Phân loại & chuẩn hoá** (`fundamentals/normalize.py`): `classify_company` đếm số trường khác 0 và khác null theo tiền tố `bsb` (bank) / `bsi` (insurance) / `bss` (securities) ở kỳ quý mới nhất của bảng cân đối; tiền tố lớn nhất và ≥ `CLASSIFICATION_MIN_NONZERO_FIELDS = 10` ra loại tương ứng, còn lại là `normal`. `statement_rows` bỏ qua ô có `value == 0` (`_is_nonzero_decimal`, "ô không có = 0"), lọc mã chỉ tiêu theo `ITEM_CODE_PATTERN` (`^[a-z]+[0-9]+$`) và tập `known_codes` gộp từ `metrics()` (ghi `logger.warning` tóm tắt kèm mã chứng khoán, số lượng và mẫu mã khi có mã hợp lệ bị loại ngoài `known_codes`), ánh xạ mọi tiền tố thuyết minh `NOTE_ITEM_PREFIX = "no"` (`noc*`/`nob*`/`noi*`/`nos*`) → `note`. `profile_row` lưu `issue_shares` từ `issueShare`, `industry` từ `sector_vn or sector`.
  - **Nhịp độ, ngân sách, commit & lỗi (Ruling 1–4)**: `VietcapFinancials` giãn ≥ `DEFAULT_MIN_INTERVAL_S = 10.0` s giữa mọi lời gọi kể cả khi lỗi. `pick_symbols` (`seed_fetch_state` trước) chỉ chọn `kind = 'stock' AND status = 'listed'`, bỏ qua `status = 'empty'` trong `EMPTY_COOLDOWN_DAYS = 7` ngày và `status = 'failed'` trong `FAILED_COOLDOWN_HOURS = 24` giờ, ưu tiên chưa từng tải (`status IS NULL`) → `failed` → `fetched_at` cũ nhất, khoá dòng `financial_fetch_state` bằng `FOR UPDATE OF f SKIP LOCKED` để hai lượt song song không tải trùng mã; ngân sách mặc định `DEFAULT_MAX_SYMBOLS = 250` mã/lượt. Mỗi mã commit trong một transaction riêng (`_sync_one_symbol`): lỗi một mã không ảnh hưởng mã khác, không xoá dữ liệu cũ, ghi `status = 'failed'` và `error`; `SourceSymbolError` (404 / `data` rỗng) không tăng `consecutive_failures`, còn `SourceUnavailable` đạt `MAX_CONSECUTIVE_FAILURES = 5` mã lỗi liên tiếp thì dừng sớm với `partial`.
  - **Đối chiếu cổ phiếu & env**: `open_ssi_shares_lookup` chỉ gọi SSI `SecuritiesDetails` (`ListedShare`) khi có đủ `SSI_CONSUMER_ID` và `SSI_CONSUMER_SECRET` (cùng `SSI_BASE_URL`); nếu chỉ khai báo một trong hai thì ghi `logger.warning` rồi bỏ qua; lệch > `SHARE_MISMATCH_THRESHOLD = 0.01` (1%) ghi cảnh báo và `share_mismatches` trong `job_runs.detail`, không tự sửa; thiếu thông tin đăng nhập SSI thì ghi `ssi_cross_check = "skipped"`. Biến môi trường: `DATABASE_URL`, `BRONZE_URI`, tuỳ chọn `SSI_CONSUMER_ID`/`SSI_CONSUMER_SECRET`/`SSI_BASE_URL`.
- **Lớp gold screener bằng dbt & `latest_prices`** (`data/dbt/`, `screener/dbt_runner.py`, `jobs/screener_build.py`, migration `db/migrations/20270322000001_latest_prices.sql`, ADR-26, BR-81, BR-82):
  - **`public.latest_prices(symbol, close, ts, updated_at)`**: bảng trong `public` do dbmate quản lý; `upsert_latest_prices` (`realtime/bars_repo.py`) chạy trong cùng transaction với `upsert_bars_1m` trong `PgProcessorStore.upsert_bars` (`realtime/processor.py`), gộp theo mã giữ `ts` mới nhất và chỉ cập nhật khi `EXCLUDED.ts >= latest_prices.ts`.
  - **Project dbt (`data/dbt/`)**: chạy trong cùng process Python qua `run_dbt(args, database_url)` (`dbtRunner`), tách `DATABASE_URL` thành `DBT_PG_HOST/PORT/USER/PASSWORD/DBNAME/SSLMODE` (`dbt_env_from_url`, không lưu mật khẩu vào file, không log URL). Macro `generate_schema_name` giữ tên schema đích `gold` không bị nhân đôi. Seed `revenue_items.csv` ánh xạ doanh thu theo `company_type` (`normal`/`securities` → `isa3`, `bank` → `isb38`, `insurance` → `isi64`).
  - **Model & cột `gold.screener_snapshot` / `gold.screener_snapshot_history`**: nguồn `public.{instruments,ohlcv_1d,indicators_daily,financial_statements,company_profiles,corporate_actions}` (`data/dbt/models/sources.yml`); view `stg_quarterly_items`, `int_fundamentals_ttm`, `int_technicals`; bảng `screener_snapshot` (một dòng cho mỗi `stock`/`etf` đang `listed`/`suspended`, `as_of = max(ohlcv_1d.date)` của nhóm này, mã tạm ngừng giữ `price_date <= as_of`) và bảng incremental `screener_snapshot_history` (`unique_key = ['as_of', 'symbol']`, `delete+insert`). Các cột: định danh (`as_of`, `symbol`, `exchange`, `kind`, `company_type`, `industry`), giá & quy mô (`price_date`, `price`, `volume`, `issue_shares`, `market_cap`), BCTC (`latest_fiscal_year`, `latest_fiscal_quarter`, `net_income_ttm`, `revenue_ttm`, `eps_ttm`, `equity`, `total_assets`), chỉ số (`pe`, `pb`, `roe`, `roa`, `net_margin`, `gross_margin`, `revenue_growth_yoy`, `profit_growth_yoy`), kỹ thuật & cổ tức (`rsi14`, `sma20`, `sma50`, `sma200`, `bb_upper`, `bb_lower`, `above_sma200`, `golden_cross_5d`, `macd_cross_up`, `vol_ratio_20d`, `close_5d_ago`, `close_21d_ago`, `close_63d_ago`, `high_52w`, `low_52w`, `avg_traded_value_20d`, `macd_cross_up_age`, `macd_cross_down_age`, `dividend_ttm_per_share`), `built_at`. `dividend_ttm_per_share` tổng `cash_per_share` của `corporate_actions` (`kind = 'cash_dividend'`, `status <> 'conflict'`, `ex_date` trong `(price_date - 365, price_date]`, trả `0` cho `stock` không có cổ tức chỉ khi `corporate_actions` đã phủ đủ một năm, tức `min(ex_date)` của `cash_dividend` ≤ `price_date - 365`; chưa phủ đủ thì `NULL`, kể cả mã có cổ tức; `etf` luôn `NULL`); `macd_cross_up_age`/`macd_cross_down_age` là số phiên kể từ lần cắt gần nhất trong 20 phiên (`0..20`, quá 20 phiên thì `NULL`). Thiếu quý trong chuỗi 4 quý liên tiếp, mẫu số ≤ 0, ETF/chưa có hồ sơ, hoặc `gross_margin` ngoài `normal` đều trả `NULL` (BR-82). Kiểm tra dbt: `unique`/`not_null` trên `symbol`, `accepted_values` trên `company_type`, generic test `accepted_range` (`data/dbt/tests/generic/accepted_range.sql`, `0..20`) trên `macd_cross_up_age` và `macd_cross_down_age`, và singular test `assert_pe_null_when_eps_non_positive`. Lineage xem qua `run_dbt(["docs", "generate"], url)` sinh `data/dbt/target/{catalog.json,index.html}` (gitignored).

## 3. Dagster

`orchestration/definitions.py`, Compose profile `batch`, không có partition theo ngày. Tài nguyên `GemtradeResource` (`DATABASE_URL`).

| Asset (`orchestration/assets.py`) | Nhóm | Phụ thuộc | Gọi |
|---|---|---|---|
| `instruments` | `eod` | | `seed_instruments` |
| `derivatives_catalog` | `eod` | `instruments` | `seed_derivatives` |
| `instrument_groups` | `eod` | `instruments`, `derivatives_catalog` | `seed_groups` |
| `ohlcv_1d` | `eod` | `instruments` | `refresh_daily` (`refresh_market`) |
| `trading_calendar` | `eod` | `ohlcv_1d` | `build_calendar` từ 1/1 năm hiện tại |
| `futures_daily_bars` | `eod` | `ohlcv_1d`, `trading_calendar` | `futures_daily_bars` |
| `indicators_daily` | `eod` | `ohlcv_1d`, `futures_daily_bars` | `compute_indicators` |
| `alerts_1d` | `eod` | `indicators_daily`, `futures_daily_bars` | `evaluate_alerts_1d` (`alerts_1d`) |
| `reference_prices` | `preopen` | | `seed_reference` |
| `corporate_actions_sync` | `corporate` | | job `corporate_actions` (05:30 VN) |
| `trading_settle_t2`, `trading_corporate_actions`, `trading_instrument_expiry` | `preopen` | chuỗi tuần tự | `POST /internal/jobs/{settle-t2,apply-corporate-actions,expire-instruments}` |
| `alerts_housekeeping` | `preopen` | `trading_instrument_expiry` | `alert_housekeeping` (`alerts_housekeeping`) |
| `corporate_actions_postcheck` | `eod` | `ohlcv_1d` | `corporate_actions_postcheck` |
| `trading_mark_to_market` | `eod` | `futures_daily_bars` | `POST /internal/jobs/mark-to-market` |
| `trading_ledger_reconcile` | `eod` | `trading_mark_to_market` | `POST /internal/jobs/reconcile-ledger` |
| `financial_statements` | `fundamentals` | | `sync_financials` (`DEFAULT_MAX_SYMBOLS = 250`) |
| `screener_snapshot` | `screener` | | `build_screener` (`dbt build --select +screener_snapshot+`) |
| `screen_diff` | `screener` | `screener_snapshot` | `POST /internal/jobs/screen-diff` (`as_of` mới nhất trong `gold.screener_snapshot_history`, fallback `gemtrade.now().date()`) |

Asset check (`orchestration/checks.py`): `ohlc_valid` (trên `ohlcv_1d`), `no_bars_on_non_trading_days` (trên `trading_calendar`), `rows_match_ohlcv` (trên `indicators_daily`). `run_recorded` ghi `job_runs` như CLI; `partial` coi là thành công, `failed` thành `Failure` (`financial_statements` gọi thẳng `sync_financials` vì hàm này tự gọi `run_job`, vẫn dùng chung `_raise_if_failed`).

| Job | Chọn | Schedule | Cron (múi `Asia/Ho_Chi_Minh`) |
|---|---|---|---|
| `nightly_eod` | nhóm `eod` | `nightly_eod_schedule` | `0 16 * * 1-5` (BR-23: nến ngày chốt sau 15:30) |
| `preopen_reference` | nhóm `preopen` | `preopen_reference_schedule` | `0 6 * * 1-5` (khoảng 2.020 mã cần ba cửa sổ giờ; 06:00 là mốc muộn nhất kịp 08:45) |
| `financials_sync` | nhóm `fundamentals` | `financials_sync_schedule` | `0 19 * * *` (mỗi tối, sau `nightly_eod` 16:00 và tránh cửa sổ sáng 05:30/06:00) |
| `screener_build` | nhóm `screener` | `screener_build_schedule` | `30 20 * * 1-5` (thứ 2–6 sau `nightly_eod` 16:00 và lượt đầu `financials_sync` 19:00) |

## 4. Bronze (Parquet append-only)

- Lịch sử: `BronzeWriter.write` (`bronze.py`) ghi `{BRONZE_URI}/bronze/{source}/{dataset}/dt={YYYY-MM-DD}/{run_id}.parquet`, dataset `ohlcv_1d` (`jobs/ingest_daily.py`), thêm cột `_ingested_at`. File cục bộ tạo độc quyền (`xb`), không bao giờ ghi đè; cột kiểu lẫn thì chuyển hết về chuỗi.
- BCTC: `BronzeWriter.write` (`jobs/financials_sync.py`) ghi `{BRONZE_URI}/bronze/vietcap/financials/dt={YYYY-MM-DD}/{run_id}-{symbol}.parquet` với cột `endpoint` và `body` (chuỗi JSON nguyên bản từ Vietcap), thêm `_ingested_at`.
- Tick: archiver ghi `{thư mục từ BRONZE_URI}/bronze/{src}/ticks/dt={YYYY-MM-DD}/{id đầu}-{id cuối}.parquet` (xem [03](03-realtime.md)).
- Đường dẫn S3 dùng `S3_*` khi `BRONZE_URI` không phải `file://`; archiver và `md build-replay` chỉ chạy với `file://`.

## 5. Chỉ báo

- Danh mục chung: `packages/contracts/src/indicators.ts` (`INDICATOR_CATALOG`, 8 chỉ báo: `sma, ema, rsi, macd, bollinger, stochastic, atr, volumeMa`), xuất ra `data/src/gemtrade_data/contracts/indicator_catalog.json`.
- Triển khai Python: `indicators/streams.py` (dòng tăng dần), `indicators/compute.py` (`compute_indicator`, `warmup_bars`: sma/volumeMa/bollinger = `n`; ema/rsi/atr = `3*n`; macd = `3*slow + signal`; stochastic = `k + smooth + d - 2`), `indicators/reference.py` (bản tham chiếu), `indicators/golden.py` (sinh golden vector, `pnpm golden:gen`). TS: `packages/indicators-ts/src/`; hai bên khớp qua `packages/contracts/fixtures/indicators/*.json` (BR-24).
- `indicators_daily` (`jobs/indicators_daily.py`): 16 cột theo `COLUMN_SPECS`: `sma20, sma50, sma200, ema12, ema26, rsi14, macd, macd_signal, macd_hist, bb_upper, bb_middle, bb_lower, stoch_k, stoch_d, atr14, volume_ma20`; ô trong cửa sổ warm-up là NULL (BR-25). Lưu **đơn vị thực** (float), không áp `priceScale`. Upsert idempotent, commit từng mã.

## 6. Hợp đồng sinh mã

`pnpm contracts:gen` (`packages/contracts/scripts/gen.mjs`) sinh `packages/contracts/generated/schema/contracts.schema.json` và `data/src/gemtrade_data/contracts/_generated.py` (pydantic **strict**: `px=125300.0` hoặc `"125300"` bị từ chối). `pnpm contracts:check` kiểm không lệch.
