# P3 Corporate-Action Sources Spike

Date: 2026-11-29  
Scope: Task 2 (P3.6, BR-47, BR-48, Ruling 1)

## DNSE

- **Public OpenAPI spec check:** `spec/dnse-openapi-2026-09-15.yaml` lists only `/accounts/{accountNo}/corporate-action-history` (line 4708, brokerage-account scoped, not market-wide).
- **Market-wide endpoint:** `GET /market/corporate-actions` (verified live against `https://openapi.dnse.com.vn/market/corporate-actions` using `DnseClient` HMAC-SHA256 signing; discovered via `vnstock_oapi/sources/dnse.py`).
- **Auth & quota:** Uses existing `DNSE_API_KEY` / `DNSE_API_SECRET` (`DnseClient` signed headers). No separate quota documented; single call returns all upcoming events.
- **Params:** Accepts no required query params; `symbol`, `pageIndex`, `pageSize`, `fromDate`, `toDate` are ignored by the server (`pagination: { pageIndex: 1, pageSize: 1000, totalRecords: 55 }`, returning 52 upcoming rows with `exDate >= 2026-11-30`).
- **Sample response:** `data/tests/fixtures/corporate_events/dnse/market_corporate_actions.json` (52 upcoming events: 17 cash dividends, 2 stock dividends, 1 bonus shares, plus rights offerings and shareholder meeting notices).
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

## vnstock

- **Version & installation:** `vnstock==6.0.1` (with `vnstock-oapi==0.1.2`), installed from `--extra-index-url https://vnstocks.com/api/packages` (not on public PyPI).
- **Functions & sources:**
  - `Reference("dnse").equity.corporate_actions()` — calls the same DNSE `GET /market/corporate-actions` endpoint (requires `DNSE_API_KEY`, `DNSE_API_SECRET`), returning a pandas DataFrame with columns `['symbol', 'event_title', 'ex_date', 'record_date', 'event_description']` (drops `processDate`). Fixture: `data/tests/fixtures/corporate_events/vnstock/dnse_corporate_actions.json`.
  - `Reference("ssi").company(sym).events(start, end)` / `Reference("fhsc").company(sym).events(start, end)` — require `SSI_API_KEY`+`SSI_API_SECRET` or `FHSC_API_KEY` (`CredentialError` without keys).
  - `vci` and `tcbs` sources raise `UnsupportedError (VNSTOCK_ROUTE_UNSUPPORTED)` on `reference.company.events` in `vnstock` 6.0.1.
- **License:** `LicenseRef-Vnstock-Proprietary` (personal/research/non-commercial use; acceptable for this graduation project with an entry in `license-exceptions.json`, must be replaced before commercial launch).

## Field mapping

| Our column | DNSE (`/market/corporate-actions`) | vnstock (`Reference("dnse").equity.corporate_actions()`) | Notes |
|---|---|---|---|
| `symbol` | `symbol` | `symbol` | Uppercase ticker |
| `kind` | Parsed from `name`: `"Trả cổ tức bằng tiền mặt"` → `cash_dividend`; `"Trả cổ tức bằng cổ phiếu"` → `stock_dividend`; `"Thưởng cổ phiếu"` → `bonus_shares` | Parsed from `event_title` (same Vietnamese strings) | Rights offerings (`Phát hành thêm`) and AGM/EGM notices are skipped |
| `kind_class` | `cash` for `cash_dividend`; `shares` for `stock_dividend` / `bonus_shares` | Same | Prevents duplicate actions when sources label stock dividend vs bonus differently |
| `ex_date` | `exDate` (`YYYY-MM-DD`) | `ex_date` (Timestamp in UTC+7 → `.date()`) | Normalized to `YYYY-MM-DD` |
| `record_date` | `recordDate` (`YYYY-MM-DD` or `""` → `NULL`) | `record_date` (Timestamp → `.date()`) | Optional |
| `payment_date` | `processDate` (`YYYY-MM-DD` or `""` → `NULL`) | Not returned by vnstock `dnse` wrapper | Falls back to `ex_date + 15` trading days on apply if `NULL` |
| `cash_per_share` | Parsed from `description`: `(\d+(?:[.,]\d+)?)\s*đồng/CP` → integer VND (or `%` of 10,000 par × 100) | Parsed from `event_description` | Integer VND per share |
| `ratio_numerator` / `ratio_denominator` | Parsed from `description`: `tỷ lệ\s*(\d+)\s*:\s*(\d+)` → `den:num` (e.g. `100:7` means 7 new per 100 held → `num=7, den=100`, gcd-reduced) | Parsed from `event_description` | Stored gcd-reduced (`100:15` → `3/20`) |

## Cross-check

### A. Upcoming DNSE vs vnstock (`dnse` wrapper) — 2026-11-30..2026-12-28 (20 dividend/bonus events)

Both DNSE direct and `vnstock` (`Reference("dnse")`) return identical `symbol`, `ex_date`, `record_date`, and `description` values for all 20 dividend/bonus events (PSL, VLP, MPY, ULG, GND, SPM, IDP, HMS, TV2, GDT, AMY, VHC, DRL, CNC, SJG, TDB, SAB, BQP, SJS, FOX). DNSE direct additionally provides `processDate` (`payment_date`).

### B. Historical `adjustment_events` in dev DB (2026-11-20..2026-11-26)

DNSE `/market/corporate-actions` only returns upcoming events (`exDate >= 2026-11-30`), and `vnstock` `ssi`/`fhsc` historical endpoints require separate commercial API keys (`SSI_API_KEY`/`FHSC_API_KEY`). Checking the 9 `adjustment_events` rows in the dev DB against our adjustment formulas (`old_close - cash` or `old_close * den / (den + num)`):

| Symbol | `ref_date` | `old_close` | `new_close` | Implied action | Expected adjusted close | Match within 1 tick? |
|---|---|---|---|---|---|---|
| DXP | 2026-11-20 | 13,500 | 11,740 | 15% stock dividend (`3/20`) | `13500 * 20 / 23 = 11,739.13` | Yes (11,740, < 10 VND tick) |
| NSH | 2026-11-20 | 3,800 | 3,700 | 100 VND/share cash | `3800 - 100 = 3,700` | Yes (exact) |
| BVH | 2026-11-25 | 56,900 | 56,090 | 810 VND/share cash | `56900 - 810 = 56,090` | Yes (exact) |
| GDA | 2026-11-25 | 12,250 | 11,140 | 10% stock dividend (`1/10`) | `12250 * 10 / 11 = 11,136.36` | Yes (11,140, < 10 VND tick) |
| MSH | 2026-11-25 | 34,600 | 30,600 | 4,000 VND/share cash | `34600 - 4000 = 30,600` | Yes (exact) |
| ABI | 2026-11-26 | 19,100 | 17,600 | 1,500 VND/share cash | `19100 - 1500 = 17,600` | Yes (exact) |
| FPT | 2026-11-26 | 44,500 | 43,500 | 1,000 VND/share cash | `44500 - 1000 = 43,500` | Yes (exact) |
| PDN | 2026-11-26 | 77,500 | 76,500 | 1,000 VND/share cash | `77500 - 1000 = 76,500` | Yes (exact) |
| VPX | 2026-11-26 | 21,150 | 14,590 | 45% stock dividend (`9/20`) | `21150 * 20 / 29 = 14,586.21` | Yes (14,590, < 10 VND tick) |

## Decision

- **`CORPORATE.primarySource = "dnse"`** (seeded in `packages/contracts/market-rules/seed.json` and migration `20270201000001`).
- **Rationale:** DNSE `GET /market/corporate-actions` is live, uses our existing `DNSE_API_KEY` / `DNSE_API_SECRET` credentials, returns structured `exDate`, `recordDate`, and `processDate` (`payment_date`), and covers the entire VN market in a single request. `vnstock` (`Reference("dnse")`) wraps the same endpoint without `processDate`, while `vnstock` `ssi`/`fhsc` require separate API keys and `vci`/`tcbs` are unsupported in `vnstock` 6.0.1.
- **Post-check:** `adjustment_events` (from `refresh-daily`) post-checks every applied action after its ex-date at 16:00 EOD. Manual CSV import (`gemtrade-data import-corporate-actions`) remains the override for historical backfills or any missed event.

## Risks

- **Upcoming-only window:** DNSE `/market/corporate-actions` only returns upcoming events (`exDate >= today`), so the 05:30 VN daily sync must run before each ex-date; missed days require manual CSV import.
- **Prose parsing:** Cash amount and share ratio are embedded in Vietnamese `description` text (`500 đồng/CP`, `tỷ lệ 100:7`); unusual phrasing (e.g., decimal percentages like `100:90,8657` on rights offerings, or mixed cash+stock in one notice) must be logged as unparsed/warning rather than silently misapplied.
- **vnstock package index:** `vnstock` 6.0.1 is hosted on `https://vnstocks.com/api/packages` rather than public PyPI, and carries `LicenseRef-Vnstock-Proprietary`.
