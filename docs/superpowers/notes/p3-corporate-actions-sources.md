# P3 Corporate-Action Sources Note

Date: 2026-11-29  
Scope: Task 2 & S6 review C2 / I10 (P3.6, BR-47, BR-48, Ruling 1)

## Automatic Source: DNSE

- **Public OpenAPI spec check:** `spec/dnse-openapi-2026-09-15.yaml` lists only `/accounts/{accountNo}/corporate-action-history` (line 4708, brokerage-account scoped, not market-wide).
- **Market-wide endpoint:** `GET /market/corporate-actions` (verified live against `https://openapi.dnse.com.vn/market/corporate-actions` using `DnseClient` HMAC-SHA256 signing).
- **Auth & quota:** Uses existing `DNSE_API_KEY` / `DNSE_API_SECRET` (`DnseClient` signed headers). Single call returns all upcoming market-wide events.
- **Params:** Accepts no required query params; returns upcoming events (`exDate >= today`, fixture `data/tests/fixtures/corporate_events/dnse/market_corporate_actions.json` has 52 upcoming events: 20 parsed + 32 out-of-scope skipped — see breakdown below).
  ```json
  {
    "symbol": "PSL",
    "name": "Trả cổ tức bằng tiền mặt",
    "exDate": "2026-11-30",
    "recordDate": "2026-12-01",
    "processDate": "2026-12-24",
    "description": "Trả cổ tức năm 2025 bằng tiền 500 đồng/CP"
  }
  ```

### Fixture Breakdown (52 Live DNSE Rows: 20 Parsed, 32 Out-of-Scope Skipped)

Audited on `data/tests/fixtures/corporate_events/dnse/market_corporate_actions.json` (and locked in `data/tests/test_dnse_events.py::test_fixture_breakdown_of_parsed_and_out_of_scope_skipped_shapes`):

| Classification | DNSE `name` | Count | Sample `description` | Handling |
|---|---|---:|---|---|
| Parsed (`cash_dividend`) | `Trả cổ tức bằng tiền mặt` | 17 | `Trả cổ tức năm 2025 bằng tiền 500 đồng/CP` | Mapped to `cash_dividend` |
| Parsed (`stock_dividend`) | `Trả cổ tức bằng cổ phiếu` | 2 | `Trả cổ tức năm 2026 bằng cổ phiếu tỷ lệ 100:7` | Mapped to `stock_dividend` |
| Parsed (`bonus_shares`) | `Thưởng cổ phiếu` | 1 | `Thưởng cổ phiếu tỷ lệ 100:15` | Mapped to `bonus_shares` |
| Out-of-scope (skipped) | `Lấy ý kiến CĐ bằng văn bản` | 18 | `Lấy ý kiến cổ đông bằng văn bản năm 2026 đợt 4` | Written shareholder ballot; no cash/share ledger impact |
| Out-of-scope (skipped) | `Họp ĐHCĐ bất thường` | 8 | `Họp ĐHCĐ bất thường năm 2026` | Extraordinary General Meeting (EGM); no ledger impact |
| Out-of-scope (skipped) | `Họp ĐHCĐ thường niên` | 4 | `Họp ĐHCĐ thường niên năm 2027` | Annual General Meeting (AGM); no ledger impact |
| Out-of-scope (skipped) | `Phát hành thêm` | 2 | `Thực hiện quyền mua cổ phiếu phát hành thêm tỷ lệ 100:50 giá 10000 đồng/CP` | Paid rights offering (`ABB`, `VFS`); not modeled in paper ledger |

All 32 `source_skipped` rows are out-of-scope event types — zero dividend or bonus-share phrasing variations were missed.

## Why `vnstock` Was Removed (2026-11-29)

1. **Circular "cross-check":** `vnstock`'s `Reference("dnse").equity.corporate_actions()` called the exact same DNSE `/market/corporate-actions` endpoint (while dropping `processDate`), so comparing DNSE against `vnstock` was comparing DNSE against itself (`confirmed` gave false assurance). Meanwhile `vci` and `tcbs` were unsupported in `vnstock` 6.0.1 and `ssi`/`fhsc` required separate commercial keys.
2. **Closed-source private index alongside secrets:** `vnstock==6.0.1` (`vnstock-oapi==0.1.2`) was distributed as a closed-source compiled wheel from a non-explicit private index (`https://vnstocks.com/api/packages`) and ran in the Dagster container with `DNSE_API_KEY`/`DNSE_API_SECRET` in its environment.
3. **No independent automatic second source:** Rather than keeping a non-independent third-party binary, `vnstock` and its private index were removed completely on 2026-11-29.

## Field Mapping (DNSE → `corporate_action_observations`)

| Our column | DNSE (`/market/corporate-actions`) | Notes |
|---|---|---|
| `symbol` | `symbol` | Uppercase ticker |
| `kind` | Parsed from `name`: `"Trả cổ tức bằng tiền mặt"` → `cash_dividend`; `"Trả cổ tức bằng cổ phiếu"` → `stock_dividend`; `"Thưởng cổ phiếu"` → `bonus_shares` | Rights offerings and AGM/EGM notices are skipped |
| `kind_class` | `cash` for `cash_dividend`; `shares` for `stock_dividend` / `bonus_shares` | Prevents duplicate actions across share classifications |
| `ex_date` | `exDate` (`YYYY-MM-DD`) | Normalized ISO date |
| `record_date` | `recordDate` (`YYYY-MM-DD` or `""` → `NULL`) | Optional |
| `payment_date` | `processDate` (`YYYY-MM-DD` or `""` → `NULL`) | Falls back to `ex_date + 15` trading days on apply if `NULL` |
| `cash_per_share` | Parsed from `description`: `(\d+(?:[.,]\d+)?)\s*đồng/CP` → integer VND (or `%` of 10,000 par × 100) | Integer VND per share |
| `ratio_numerator` / `ratio_denominator` | Parsed from `description`: `tỷ lệ\s*(\d+)\s*:\s*(\d+)` → `den:num` | Stored gcd-reduced (`100:15` → `3/20`) |

## What Verifies Data Now

- **Primary source (`CORPORATE.primarySource = "dnse"`):** DNSE observations land as `single_source` and auto-apply because `source == primarySource`. The `confirmed` / `conflict` statuses remain supported in the schema and reconciliation logic if a second automatic source is added in the future.
- **Post-check against `adjustment_events`:** `corporate_actions_postcheck` (run after `ohlcv_1d` refresh in `nightly_eod`) checks every applicable action (`confirmed`, `manual`, `single_source`) within the 30-day ex-date window against `adjustment_events` (price adjustment implied by `old_close` vs `new_close`) and alerts on missing or mismatched adjustments.
- **Manual CSV override:** `gemtrade-data import-corporate-actions --file <csv>` writes `source='manual'` (`status='manual'`), which always overrides automatic observations for historical backfills or corrections.

## Risks

- **Single automatic source:** Without an independent secondary feed, pre-ex-date errors from DNSE are caught only by manual inspection/CSV override or post-ex-date via `adjustment_events` (`corporate_actions_postcheck`).
- **Upcoming-only window:** DNSE `/market/corporate-actions` only returns upcoming events (`exDate >= today`), so the 05:30 VN daily sync must run before each ex-date; missed days require manual CSV import.
- **Prose parsing:** Cash amount and share ratio are embedded in Vietnamese `description` text; unusual phrasing is logged as skipped/warning rather than misapplied.
