# 08. Giao dịch phái sinh HĐTL VN30 (S6 Core)

Lõi tài khoản, đặt lệnh và khớp lệnh hợp đồng tương lai VN30: `packages/trading-core/src/derivatives-policy.ts`, `packages/trading-core/src/futures.ts`, `packages/trading-store/src/futures.ts`, `apps/api/src/trading/place-futures-order.ts`, `apps/api/src/trading/marks.ts`, `apps/worker/src/matcher/apply-futures-fill.ts`, `db/migrations/20270201000004_futures_trading.sql`. Giám sát ký quỹ realtime (`riskCheck` 80%/90%), MTM cuối ngày, đáo hạn HĐTL và UI danh mục phái sinh thuộc **S7** (`P4.3`–`P4.5`).

## 1. Tài khoản và sổ cái

- Tài khoản `kind = 'derivatives'` được tạo lười cùng tài khoản `base` khi gọi `GET /api/v1/accounts` (`ensurePersonalAccounts`, `packages/trading-store/src/accounts.ts`), số dư ban đầu `DERIVATIVES_INITIAL_CASH = 500_000_000` VND (BR-30).
- Tiền nằm ở bucket người dùng `fut.cash`, chiếu sang `futures_balances.cash` **không có CHECK ≥ 0** (lỗ phái sinh có thể vượt tiền; Ruling 10). Tài khoản cơ sở vẫn dùng `cash_balances` với sàn ≥ 0.
- Vị thế: bucket `fut.position` (số HĐ có dấu, dương = long) chiếu sang `futures_positions (account_id, symbol, net_qty, avg_price, last_settle_price)`.
- Đối ứng hệ thống: `sys.market` (hợp đồng), `sys.mtm` (lãi/lỗ thực hiện), `sys.fees`, `sys.tax`. `reconcileAccount` đối chiếu cả `fut.cash` và `fut.position`, trong một snapshot REPEATABLE READ.

## 2. Tham số, ký quỹ, phí, thuế

- Scope `VN30F` trong `market_rule_sets` (migration `20270201000001_market_rule_scopes_s6.sql`, Ruling 15): `lotSize 1`, `tickSizes [{minPrice 0, tick 1}]` (0,1 điểm), `bandBps 700`, `initialMarginBps 1700`, `feePerContract 20000`, `taxBps 5`.
- Giá lưu dạng số nguyên theo `price_scale` (VN30F: `1` ⇒ `13000` = `1.300,0` điểm). `vndPerPriceUnit = future_details.multiplier / 10^price_scale` = `100.000 / 10 = 10.000` đ.
- Danh nghĩa `futuresNotional = qty × price × vndPerPriceUnit`; ký quỹ ban đầu `initialMargin = ⌈notional × 1700 / 10.000⌉` (1 HĐ @ `1.300,0` → `22.100.000` đ).
- Phí `futuresFee = 20.000` đ/HĐ/chiều; thuế `futuresTax = ⌈notional × 5 × 1700 / 10^8⌉` (1 HĐ @ `1.300,0` → `11.050` đ).
- **Giá đánh dấu (mark, Ruling 11):** `quote:{sym}.px` → `reference_prices.ref` của ngày giao dịch → `last_settle_price ?? avg_price`. Hai bước đầu do `readFuturesMarks` (`apps/api/src/trading/marks.ts`) đọc, dùng chung cho đặt lệnh và màn hình tài khoản, nên ký quỹ người dùng thấy là ký quỹ được áp dụng.
- `marginSnapshot`: tài sản ròng = `fut.cash` + Σ lãi/lỗ chưa thực hiện tại mark (`(mark − (last_settle_price ?? avg_price)) × net × vpu`); ký quỹ đang dùng = Σ ký quỹ vị thế tại mark + Σ ký quỹ phần còn lại **toàn bộ** của các lệnh mở tại `margin_price`; ký quỹ khả dụng = tài sản ròng − ký quỹ đang dùng.

## 3. Đặt lệnh (BR-52)

- Chỉ `LO` và `MKT`; `ATO`/`ATC` → `422 ORDER_TYPE_NOT_SUPPORTED`. Phiên lấy từ `sys:state` `phase:DERIVATIVES`; `orders.market = 'DERIVATIVES'`; không phong tỏa tiền, lưu `margin_price` (LO → giá giới hạn, MKT → giá trần).
- Chỉ **phần mở mới** của lệnh cần ký quỹ (`openingQuantity`): lệnh ngược chiều vị thế đóng tối đa `|net| − Σ phần còn lại của các lệnh mở cùng hợp đồng, cùng chiều`. Vì vậy long 22 đặt được một lệnh SELL 22 miễn ký quỹ; lệnh SELL 22 thứ hai, thứ ba bị coi là mở short và cần ký quỹ. Lệnh chỉ đóng (phần mở = 0) luôn được nhận, kể cả khi ký quỹ khả dụng âm, để người dùng luôn thoát được vị thế lỗ.
- Thiếu ký quỹ → `422 ORDER_MARGIN_INSUFFICIENT`. Khóa tài khoản → lệnh → vị thế HĐTL theo thứ tự cố định nên hai lệnh mở đồng thời không vượt ký quỹ.
- **Alias (Ruling 12):** `symbol` có thể là mã thật (`41I1GC000`) hoặc `VN30F1M`/`VN30F2M`. `resolveFuturesAlias` (`packages/trading-store/src/futures.ts`) tra `continuous_futures_on(tradingDate)` cho ngày giao dịch của lệnh, trước bước tra idempotency:
  - lệnh, khớp, vị thế dùng mã thật; `orders.requested_symbol` lưu alias, DTO trả `requestedSymbol`;
  - fingerprint tính trên mã thật: gửi lại cùng `clientOrderId` cùng ngày → `200` lệnh cũ; sau khi alias roll → `409 ORDER_IDEMPOTENCY_KEY_REUSED`;
  - alias không còn hợp đồng → `422 ORDER_CONTRACT_UNRESOLVED` (khóa đã tồn tại → 409).

## 4. Khớp lệnh (worker)

- Matcher khớp lệnh HĐTL theo luật nến S5 (lô 1), dispatch theo `instrument.kind === "future"` (`apply-bar-fill.ts`, `market-order.ts` → `apply-futures-fill.ts`).
- Lãi/lỗ thực hiện trên phần đóng so với `last_settle_price ?? avg_price`; đảo chiều mở phần còn lại tại giá khớp; `fut.cash` += lãi/lỗ − phí − thuế.
- Hợp đồng thiếu dòng `future_details` → không khớp, log cảnh báo kèm `orderId` và `symbol`, lệnh vẫn mở (không bỏ qua im lặng).

## 5. Reset

- Server cho phép reset cả tài khoản phái sinh (Ruling 9), nhưng web chỉ hiện nút reset và chọn giai đoạn ở tài khoản cơ sở (Ruling 16): reset phái sinh trước S7 sẽ bỏ lại vị thế HĐTL mở mà không MTM/đóng.

## 6. Phần còn lại thuộc S7

- `P4.3`: `riskCheck` theo nến 1m (cảnh báo 80%, đóng bắt buộc 90%, BR-54).
- `P4.4`: MTM cuối ngày và đáo hạn HĐTL (BR-53, BR-55).
- `P4.5`: Danh mục phái sinh, tỷ lệ ký quỹ trên `/trade` (F-10).

## 7. Bảng BR thi hành

| BR | Nội dung | File thi hành |
|---|---|---|
| BR-30 | Tài khoản phái sinh 500 triệu VND, độc lập với tài khoản cơ sở | `packages/contracts/src/trading.ts` (`DERIVATIVES_INITIAL_CASH`), `packages/trading-store/src/accounts.ts` |
| BR-51 | Long/short, T+0, vị thế ròng theo hợp đồng; lãi/lỗ thực hiện, phí, thuế khi khớp | `packages/trading-core/src/futures.ts` (`applyFuturesFill`), `packages/trading-core/src/derivatives-policy.ts` (`fillPostings`), `apps/worker/src/matcher/apply-futures-fill.ts` |
| BR-52 | Mở vị thế mới chỉ khi tài sản ròng − ký quỹ đang dùng ≥ ký quỹ yêu cầu (tính cả lệnh đóng đang chờ) | `packages/trading-core/src/derivatives-policy.ts` (`checkOrder`), `packages/trading-core/src/futures.ts` (`openingQuantity`, `marginSnapshot`), `apps/api/src/trading/marks.ts` |
