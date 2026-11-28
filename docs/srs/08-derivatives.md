# 08. Giao dịch phái sinh HĐTL VN30 (S6 Core)

Cài đặt lõi tài khoản và khớp lệnh hợp đồng tương lai VN30 (`packages/trading-core/src/derivatives-policy.ts`, `packages/trading-store/src/futures.ts`, `apps/api/src/trading/`, `apps/worker/src/matcher/apply-bar-fill.ts`, `db/migrations/20270201000004_futures_trading.sql`). Phần giám sát ký quỹ realtime (`riskCheck` 80%/90%), MTM cuối ngày / đáo hạn HĐTL và UI danh mục phái sinh thuộc **S7** (`P4.3`–`P4.5`).

## 1. Tài khoản và sổ cái

- Tài khoản `kind = 'derivatives'` được tạo idempotent cùng tài khoản `base` trong `GET /api/v1/accounts` (`ensureUserAccounts`, `packages/trading-store/src/accounts.ts`) với `DERIVATIVES_INITIAL_CASH = 500_000_000` VND (BR-30).
- Tài khoản phái sinh dùng `cash_balances` (`available` làm `balance` tổng; `held = 0` trong S6) và bảng `futures_positions (account_id, symbol, net_qty, avg_entry_price)` (dương = long, âm = short, chỉ số `price_scale = 1`).
- Sổ cái kép (`packages/trading-core/src/ledger.ts`): các bucket `cash.available`, `fut.long`, `fut.short`, `sys.fut_pnl`, `sys.fee`, `sys.tax`.

## 2. Ký quỹ, phí, thuế (`packages/trading-core/src/derivatives-policy.ts`)

- Scope quy tắc `DERIVATIVES` (`market_rule_sets`, migration `20270201000001_market_rule_scopes_s6.sql`):
  - `multiplier = 100_000` VND/điểm, `initialMarginRateBps = 1700` (17%), `maintenanceMarginRateBps = 1300` (13%), `warningRatioBps = 8000`, `forceCloseRatioBps = 9000`.
  - `feePerContract = 20_000` VND/HĐ (`futuresFee`), `taxRateBps = 5` (0,05% trên giá trị danh nghĩa, `futuresTax`), hệ số `price_scale = 1` (`futuresNotional(price, qty, multiplier)` chia `10`).
- **Ký quỹ ban đầu (`initialMargin`)**: `ceil(qty * price * multiplier / 10 * initialMarginRateBps / 10_000)`. Ví dụ 1 HĐ @ `1.300,0` (int `13000`) → danh nghĩa `130.000.000`, ký quỹ `22.100.000` đ.
- **Ký quỹ sử dụng (`marginInUse`)**: tổng ký quỹ ban đầu trên `abs(net_qty)` của các vị thế mở (tại `avg_entry_price`) **cộng** ký quỹ của các lệnh mở làm tăng rủi ro (cơ chế worst-case theo từng hợp đồng để tránh hai lệnh mở đồng thời vượt ký quỹ khả dụng).
- **Lãi/lỗ thực hiện (`futures_realized_pnl`)**: đóng một phần hoặc toàn phần vị thế tính `(fillPrice - avgEntry) * closedQty * multiplier / 10` (hoặc ngược dấu với short), ghi vào `cash.available` đối ứng `sys.fut_pnl`; mở vị thế hoặc đảo chiều cập nhật `avg_entry_price` theo bình quân gia quyền.

## 3. Đặt lệnh và phân giải alias `VN30F1M`

- Loại lệnh được phép: chỉ `LO` và `MKT` (`ATO`/`ATC` bị từ chối bằng `ORDER_TYPE_PHASE_MISMATCH`); kích thước lô = `1`, bước giá `0,1` điểm (int `1`), biên độ ±7% từ `reference_prices` (`limits.ts`).
- `DerivativesPolicy.checkOrder` (`derivatives-policy.ts`) kiểm tra `marginAvailable >= additionalMargin + fee + tax`; thiếu ký quỹ → `422 ORDER_MARGIN_INSUFFICIENT`.
- **Phân giải alias (Ruling 12)**: khi gửi `VN30F1M` (hoặc alias trong `CONTINUOUS_FUTURES_ALIASES`), `resolveOrderSymbol` (`packages/trading-store/src/futures.ts`) tra `continuous_futures_on(tradingDate)`:
  - Không có hợp đồng còn hiệu lực → `422 ORDER_CONTRACT_UNRESOLVED`.
  - Lưu `orders.symbol` = mã hợp đồng thật (ví dụ `41I1GC000`) và `orders.requested_symbol = 'VN30F1M'`.
  - Idempotency: gửi lại cùng `(accountId, clientOrderId)` trong ngày đáo hạn của hợp đồng cũ → `200` trả về lệnh cũ; gửi lại **sau** ngày đáo hạn khi `VN30F1M` đã roll sang hợp đồng mới → fingerprint khác → `409 ORDER_IDEMPOTENCY_KEY_REUSED`.

## 4. Phần còn lại thuộc S7

- `P4.3`: `riskCheck` theo nến 1m (cảnh báo 80%, đóng bắt buộc 90%, BR-54).
- `P4.4`: MTM cuối ngày và đáo hạn HĐTL (BR-53, BR-55).
- `P4.5`: Giao diện danh mục phái sinh, tỷ lệ ký quỹ và basis trên `/trade` (F-10).

## 5. Bảng BR thi hành

| BR | Nội dung | File thi hành |
|---|---|---|
| BR-30 | Tài khoản phái sinh 500 triệu VND | `packages/contracts/src/trading.ts` (`DERIVATIVES_INITIAL_CASH`), `packages/trading-store/src/accounts.ts` |
| BR-51 | Ký quỹ ban đầu HĐTL VN30 (17%), kiểm tra ký quỹ khả dụng | `packages/trading-core/src/derivatives-policy.ts`, `packages/trading-store/src/futures.ts` |
| BR-52 | Hệ số nhân 100.000 đ/điểm, phí 20.000 đ/HĐ, thuế 0,05%, lãi/lỗ thực hiện khi đóng vị thế | `packages/trading-core/src/derivatives-policy.ts`, `packages/trading-store/src/futures.ts` |
