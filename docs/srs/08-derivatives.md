# 08. Giao dịch phái sinh HĐTL VN30

Toàn bộ vòng đời giao dịch hợp đồng tương lai VN30: tài khoản, đặt/đổi giá/khớp lệnh, lệnh điều kiện & chân thoát gắn kèm, giám sát ký quỹ & thanh lý cưỡng bức, nến ngày phái sinh, MTM cuối ngày, đáo hạn tiền mặt, roll alias realtime và giao diện danh mục trên `/trade`. Các module chính: `packages/trading-core/src/derivatives-policy.ts`, `packages/trading-core/src/futures.ts`, `packages/trading-core/src/risk.ts`, `packages/trading-store/src/futures.ts`, `packages/trading-store/src/place-futures-order.ts`, `packages/trading-store/src/futures-mtm.ts`, `packages/trading-store/src/futures-expiry.ts`, `apps/api/src/trading/place-futures-order.ts`, `apps/api/src/trading/replace-order.ts`, `apps/api/src/trading/replace-conditional.ts`, `apps/api/src/trading/marks.ts`, `apps/worker/src/matcher/matcher.ts`, `apps/worker/src/matcher/apply-futures-fill.ts`, `apps/worker/src/matcher/conditional-trigger.ts`, `apps/worker/src/risk/risk-check.ts`, `apps/worker/src/risk/liquidate.ts`, `apps/worker/src/risk/futures-mark-book.ts`, `data/src/gemtrade_data/jobs/futures_daily_bars.py`, `data/src/gemtrade_data/realtime/alias_resolver.py`, `apps/web/src/trading/DerivativesPanel.tsx`, `apps/web/src/trading/derivatives-view.ts`, `apps/web/src/trading/OrderForm.tsx`, `apps/web/src/trading/ConditionalOrderForm.tsx`, `apps/web/src/trading/ConditionalOrdersPanel.tsx`, `apps/web/src/trading/ProtectButton.tsx`, `apps/web/src/pages/symbol/overlay/OrderLineHandles.tsx`, migrations `db/migrations/20270201000004_futures_trading.sql`, `20270222000002_orders_liquidation_index.sql`, `20270222000003_ledger_kind_futures.sql`, `20270616000001_conditional_orders_side.sql`.

## 1. Tài khoản và sổ cái

- Tài khoản `kind = 'derivatives'` được tạo lười cùng tài khoản `base` khi gọi `GET /api/v1/accounts` (`ensurePersonalAccounts`, `packages/trading-store/src/accounts.ts`), số dư ban đầu `DERIVATIVES_INITIAL_CASH = 500_000_000` VND (BR-30).
- Tiền nằm ở bucket người dùng `fut.cash`, chiếu sang `futures_balances.cash` **không có CHECK ≥ 0** (lỗ phái sinh có thể vượt tiền; Ruling 10). Tài khoản cơ sở vẫn dùng `cash_balances` với sàn ≥ 0.
- Vị thế: bucket `fut.position` (số HĐ có dấu, dương = long) chiếu sang `futures_positions (account_id, symbol, net_qty, avg_price, last_settle_price)`.
- Đối ứng hệ thống: `sys.market` (hợp đồng), `sys.mtm` (lãi/lỗ thực hiện), `sys.fees`, `sys.tax`. `reconcileAccount` đối chiếu cả `fut.cash` và `fut.position`, trong một snapshot REPEATABLE READ.

## 2. Tham số, ký quỹ, phí, thuế

- Scope `VN30F` trong `market_rule_sets` (migration `20270201000001_market_rule_scopes_s6.sql`, Ruling 15; schema `futuresRuleParamsSchema` trong `packages/contracts/src/market-rules.ts`): `lotSize 1`, `tickSizes [{minPrice 0, tick 1}]` (0,1 điểm), `bandBps 700`, `initialMarginBps 1700`, `feePerContract 20000`, `taxBps 5`, `marginWarnBps 8000` (mặc định 80%), `marginLiquidateBps 9000` (mặc định 90%).
- Giá lưu dạng số nguyên theo `price_scale` (VN30F: `1` ⇒ `13000` = `1.300,0` điểm). `vndPerPriceUnit = future_details.multiplier / 10^price_scale` = `100.000 / 10 = 10.000` đ.
- Danh nghĩa `futuresNotional = qty × price × vndPerPriceUnit`; ký quỹ ban đầu `initialMargin = ⌈notional × 1700 / 10.000⌉` (1 HĐ @ `1.300,0` → `22.100.000` đ).
- Phí `futuresFee = 20.000` đ/HĐ/chiều; thuế `futuresTax = ⌈notional × 5 × 1700 / 10^8⌉` (1 HĐ @ `1.300,0` → `11.050` đ).
- **Giá đánh dấu (mark, Ruling 11):** `quote:{sym}.px` → `reference_prices.ref` của ngày giao dịch → `last_settle_price ?? avg_price`. Hai bước đầu do `readFuturesMarks` (`apps/api/src/trading/marks.ts`) đọc, dùng chung cho đặt lệnh và màn hình tài khoản, nên ký quỹ người dùng thấy là ký quỹ được áp dụng.
- `marginSnapshot`: tài sản ròng = `fut.cash` + Σ lãi/lỗ chưa thực hiện tại mark (`(mark − (last_settle_price ?? avg_price)) × net × vpu`); ký quỹ đang dùng = Σ ký quỹ vị thế tại mark + Σ ký quỹ phần còn lại **toàn bộ** của các lệnh mở tại `margin_price`; ký quỹ khả dụng = tài sản ròng − ký quỹ đang dùng.

## 3. Đặt lệnh (BR-52)

- Chỉ `LO` và `MKT`; `ATO`/`ATC` → `422 ORDER_TYPE_NOT_SUPPORTED`. Phiên lấy từ `sys:state` `phase:DERIVATIVES`; `orders.market = 'DERIVATIVES'`; không phong tỏa tiền, lưu `margin_price` (LO → giá giới hạn, MKT → giá trần).
- Chỉ **phần mở mới** của lệnh cần ký quỹ (`openingQuantity`): lệnh ngược chiều vị thế đóng tối đa `|net| − Σ phần còn lại của các lệnh mở cùng hợp đồng, cùng chiều`. Vì vậy long 22 đặt được một lệnh SELL 22 miễn ký quỹ; lệnh SELL 22 thứ hai, thứ ba bị coi là mở short và cần ký quỹ. Lệnh chỉ đóng (phần mở = 0) luôn được nhận, kể cả khi ký quỹ khả dụng âm, để người dùng luôn thoát được vị thế lỗ.
- Thiếu ký quỹ → `422 ORDER_MARGIN_INSUFFICIENT`. Khóa tài khoản → lệnh → vị thế HĐTL theo thứ tự cố định nên hai lệnh mở đồng thời không vượt ký quỹ.
- **Đường đặt lệnh dùng chung:** `placeFuturesOrderInTx` (`packages/trading-store/src/place-futures-order.ts`) thực hiện kiểm tra tài khoản, kiểm tra ký quỹ (`derivativesPolicy.checkOrder`) và ghi lệnh cho cả 3 luồng: đặt lệnh API (`apps/api/src/trading/place-futures-order.ts`), đổi giá lệnh chờ (`apps/api/src/trading/replace-order.ts`, `replaceOrder`) và kích hoạt lệnh điều kiện (`apps/worker/src/matcher/conditional-trigger.ts`, `attemptFuturesTrigger` với `origin = 'conditional'`).
- **Alias (Ruling 12):** `symbol` có thể là mã thật (`41I1GC000`) hoặc `VN30F1M`/`VN30F2M`. `resolveFuturesAlias` (`packages/trading-store/src/futures.ts`) tra `continuous_futures_on(tradingDate)` cho ngày giao dịch của lệnh, trước bước tra idempotency:
  - lệnh, khớp, vị thế dùng mã thật; `orders.requested_symbol` lưu alias, DTO trả `requestedSymbol`;
  - fingerprint tính trên mã thật: gửi lại cùng `clientOrderId` cùng ngày → `200` lệnh cũ; sau khi alias roll → `409 ORDER_IDEMPOTENCY_KEY_REUSED`;
  - alias không còn hợp đồng → `422 ORDER_CONTRACT_UNRESOLVED` (khóa đã tồn tại → 409);
  - **Roll alias realtime (`AliasResolver` trong `data/src/gemtrade_data/realtime/alias_resolver.py`, `ingestor.py`, `cli.py`):** khi sang ngày giao dịch mới (giờ VN), ingestor resolve lại `VN30F1M`/`VN30F2M` từ `continuous_futures_on`, tự động đăng ký mã hợp đồng mới và hủy đăng ký mã cũ đã hết hạn (trừ mã thật được yêu cầu trực tiếp).

## 4. Khớp lệnh (worker)

- Trên mỗi nến 1m của mã `future`, `processVnBarEntry` (`apps/worker/src/matcher/matcher.ts`) chạy theo thứ tự: (1) khớp các lệnh đang mở (`applyBarFill` → `apply-futures-fill.ts`); (2) đánh giá lệnh điều kiện (`triggerConditionalsOnBar` trong `apps/worker/src/matcher/conditional-trigger.ts`) trên các nến phiên liên tục của `DERIVATIVES` (`conditionalMarketOf` + `isContinuousBar`); (3) cập nhật `FuturesMarkBook.update`; (4) chạy `runRiskCheck`.
- Matcher khớp lệnh HĐTL theo luật nến S5 (lô 1), dispatch theo `instrument.kind === "future"` (`apply-bar-fill.ts`, `market-order.ts` → `apply-futures-fill.ts`).
- Lãi/lỗ thực hiện trên phần đóng so với `last_settle_price ?? avg_price`; đảo chiều mở phần còn lại tại giá khớp; `fut.cash` += lãi/lỗ − phí − thuế.
- Hợp đồng thiếu dòng `future_details` → không khớp, log cảnh báo kèm `orderId` và `symbol`, lệnh vẫn mở (không bỏ qua im lặng).

## 5. Giám sát ký quỹ & thanh lý cưỡng bức (BR-54)

- Tỷ lệ sử dụng ký quỹ `marginUtilizationBps = ⌊marginInUse × 10.000 / netAsset⌋` (`null` khi `netAsset <= 0`) và phân loại `assessMarginRisk` (`ok` / `warn` / `liquidate` / `insolvent`) trong `packages/trading-core/src/risk.ts`.
- Sau khi khớp lệnh mở và chạy `triggerConditionalsOnBar` trên mỗi nến 1m của mã `future`, worker cập nhật `FuturesMarkBook` (`apps/worker/src/risk/futures-mark-book.ts`, nạp sẵn lúc khởi động bằng `seedFuturesMarkBook`) và chạy `runRiskCheck` (`apps/worker/src/risk/risk-check.ts`) theo pha `phase:DERIVATIVES` từ `sys:state`.
- Mỗi tài khoản `active` đang giữ vị thế mã đó (`listAccountsWithPosition`) chạy trong một giao dịch đã khóa (`lockAccount`):
  - `warn` (≥ `marginWarnBps`, 80%) hoặc `liquidate` ngoài pha `CONT`: giới hạn tần suất bằng khóa Valkey `risk:warn:{accountId}` (`NX EX 1800`, tối đa 1 lần / 30 phút), ghi thông báo `margin_warning` (`@gemtrade/notification-store`) và phát sự kiện `user:{userId}`.
  - `liquidate` (≥ `marginLiquidateBps`, 90%) trong `CONT` (`apps/worker/src/risk/liquidate.ts`): **thứ tự thanh lý** — (1) hủy toàn bộ lệnh mở `origin IN ('user', 'conditional')` trước (`cancelOpenUserFuturesOrders` trong `packages/trading-store/src/futures.ts`) để lệnh điều kiện đang chờ hoặc vừa kích hoạt không đóng trùng/đảo chiều vị thế hay còn mở trên tài khoản đóng băng, rồi đọc lại trạng thái tài khoản; (2) trừ các bước thanh lý đang mở (`listOpenLiquidationSteps`, index `orders_open_liquidation_by_account`); (3) `planLiquidation` đóng **từng 1 hợp đồng một lần** từ vị thế đang mở có **lãi/lỗ chưa thực hiện âm nhất** (hòa thì ưu tiên `|netQuantity|` lớn hơn, rồi `symbol` tăng dần) cho đến khi `assessMarginRisk` về `ok` (hoặc đóng sạch nếu `insolvent`), gộp số lượng theo mã thành lệnh `MKT` với `origin = 'liquidation'`, `client_order_id = liq_{barTsMs}_{symbol}`, `margin_price` = giá trần; (4) ghi thông báo `margin_liquidation` (`dedupe_key = liq:{accountId}:{barTsMs}`), và sau commit gọi `fillMarketOrderNow`.
  - `insolvent` (`netAsset <= 0`): thanh lý toàn bộ vị thế khi ở `CONT` và đóng băng tài khoản (`freezeAccount`, `status = 'frozen'`).

## 6. Nến ngày phái sinh, MTM cuối ngày & đáo hạn HĐTL (BR-53, BR-55)

- **Nến ngày từ nến 1m (`data/src/gemtrade_data/jobs/futures_daily_bars.py`, `build_futures_daily_bars`):** nguồn lịch sử ngày không cung cấp đủ cho HĐTL, nên cuối ngày hệ thống tổng hợp `ohlcv_1m` theo ngày giao dịch giờ VN (`Asia/Ho_Chi_Minh`) của các mã `instruments.kind = 'future'` ghi vào `ohlcv_1d` (`source = 'ohlcv_1m'`). Asset Dagster `futures_daily_bars` nằm trong `nightly_eod` trước `indicators_daily` và `trading_mark_to_market`.
- **MTM cuối ngày (BR-53):** `markToMarket` (`packages/trading-core/src/futures.ts`), `markToMarketPostings` (`packages/trading-core/src/derivatives-policy.ts`), `markFuturesToMarket` (`packages/trading-store/src/futures-mtm.ts`), chạy qua job EOD `mark-to-market` (`apps/worker/src/eod/jobs.ts`) và asset Dagster `trading_mark_to_market`. Mỗi cặp `(account, symbol)` idempotent theo `mtm:{tradingDate}:{symbol}:{accountId}` (`kind = 'futures_mtm'`, migration `20270222000003_ledger_kind_futures.sql`), cập nhật `last_settle_price` qua `saveFuturesPositionPrices`; thiếu `ohlcv_1d.close` → `missingPrices` (`partial`); tài khoản có `netAsset <= 0` sau MTM → `freezeAccount`.
- **Đáo hạn HĐTL tiền mặt (BR-55):** `finalSettlementPnl` (`packages/trading-core/src/futures.ts`) và `settleExpiredFutures` (`packages/trading-store/src/futures-expiry.ts`), chạy trong job EOD `expire-instruments`. Các HĐTL có `future_details.last_trading_date < tradingDate` và `instruments.status <> 'expired'` được tất toán theo `ohlcv_1d.close` của `future_details.underlying_index` (`VN30`) đúng ngày `last_trading_date`, **không tính phí và không tính thuế**; ghi journal `kind = 'futures_settlement'` (`idempotency_key = futx:{symbol}:{accountId}`), đóng `fut.position` về 0, ghi thông báo `futures_settled` (`dedupe_key = futx:{symbol}:{accountId}`), ghi `instrument_settlements` và chuyển `instruments.status = 'expired'`.

## 7. Danh mục phái sinh trên `/trade` (F-10)

- Khi chọn tài khoản phái sinh trên `/trade` (`apps/web/src/trading/TradePage.tsx`), giao diện hiển thị `DerivativesPanel` (`apps/web/src/trading/DerivativesPanel.tsx`) dùng dữ liệu tổng hợp từ `buildDerivativesView` (`apps/web/src/trading/derivatives-view.ts`).
- Hiển thị bảng vị thế ròng (Long/Short), giá TB, giá thanh toán gần nhất (`lastSettlePrice`), giá mark live, lãi/lỗ chưa thực hiện, độ lệch basis so với `VN30` live (`futuresBasis` trong `apps/web/src/lib/futures-basis.ts`), cùng tổng tài sản ròng, ký quỹ đang dùng, ký quỹ khả dụng và tỷ lệ sử dụng ký quỹ (`marginUtilizationBps`, `assessMarginRisk` dùng chung từ `@gemtrade/trading-core`).
- **Lệnh điều kiện & đổi giá trên giao diện phái sinh (F-26, F-21, BR-116):**
  - Mỗi vị thế mở trên `DerivativesPanel` có `ProtectButton` mở `ConditionalOrderForm` với `side` ngược vị thế (`"Bán đóng vị thế"` cho Long, `"Mua đóng vị thế"` cho Short).
  - `TradePage.tsx` (`conditionalTabFor`) mở tab `"Lệnh điều kiện"` (`ConditionalOrdersPanel`) cho tài khoản phái sinh, hiển thị cột chiều (`Mua`/`Bán`) và định dạng giá theo `priceScale`.
  - Phiếu lệnh (`OrderForm.tsx`) bật `ExitsFields` (chân cắt lỗ / chốt lời gắn kèm) cho **cả chiều mua lẫn chiều bán** trên tài khoản phái sinh.
  - Trên biểu đồ (`/symbols/:symbol`), `OrderLineHandles` (`apps/web/src/pages/symbol/overlay/OrderLineHandles.tsx`, bật qua `replaceableLineIds` trong `apps/web/src/pages/symbol/SymbolPage.tsx`) hỗ trợ kéo đổi giá cho lệnh LO phái sinh chưa khớp (`replaceOrder`) và chân điều kiện phái sinh đang `active` (`replaceConditionalOrder`).

## 8. Reset

- Server cho phép reset cả tài khoản phái sinh (Ruling 9), nhưng web chỉ hiện nút reset và chọn giai đoạn ở tài khoản cơ sở (Ruling 16).

## 9. Bảng BR thi hành

| BR | Nội dung | File thi hành |
|---|---|---|
| BR-30 | Tài khoản phái sinh 500 triệu VND, độc lập với tài khoản cơ sở | `packages/contracts/src/trading.ts` (`DERIVATIVES_INITIAL_CASH`), `packages/trading-store/src/accounts.ts` |
| BR-51 | Long/short, T+0, vị thế ròng theo hợp đồng; lãi/lỗ thực hiện, phí, thuế khi khớp | `packages/trading-core/src/futures.ts` (`applyFuturesFill`), `packages/trading-core/src/derivatives-policy.ts` (`fillPostings`), `apps/worker/src/matcher/apply-futures-fill.ts` |
| BR-52 | Mở vị thế mới chỉ khi tài sản ròng − ký quỹ đang dùng ≥ ký quỹ yêu cầu (tính cả lệnh đóng đang chờ) | `packages/trading-core/src/derivatives-policy.ts` (`checkOrder`), `packages/trading-core/src/futures.ts` (`openingQuantity`, `marginSnapshot`), `packages/trading-store/src/place-futures-order.ts` (`placeFuturesOrderInTx`), `apps/api/src/trading/marks.ts` |
| BR-53 | MTM cuối phiên theo `ohlcv_1d.close` (dựng từ `ohlcv_1m`), idempotent theo `mtm:{tradingDate}:{symbol}:{accountId}`, đóng băng nếu âm vốn | `packages/trading-core/src/futures.ts` (`markToMarket`), `packages/trading-core/src/derivatives-policy.ts` (`markToMarketPostings`), `packages/trading-store/src/futures-mtm.ts` (`markFuturesToMarket`), `data/src/gemtrade_data/jobs/futures_daily_bars.py` (`build_futures_daily_bars`) |
| BR-54 | Cảnh báo ký quỹ ≥ `marginWarnBps` (80%, 1 lần / 30 phút), thanh lý cưỡng bức ≥ `marginLiquidateBps` (90%) trong `CONT` (hủy lệnh mở `user` & `conditional` trước), đóng băng khi âm vốn | `packages/trading-core/src/risk.ts` (`marginUtilizationBps`, `assessMarginRisk`, `planLiquidation`), `packages/trading-store/src/futures.ts` (`cancelOpenUserFuturesOrders`), `apps/worker/src/risk/risk-check.ts` (`runRiskCheck`), `apps/worker/src/risk/liquidate.ts` (`liquidateLockedAccount`) |
| BR-55 | Thanh toán tiền mặt khi HĐTL VN30 đáo hạn theo `ohlcv_1d.close` của `VN30` (không phí/thuế); roll alias `VN30F1M`/`VN30F2M` hằng ngày | `packages/trading-core/src/futures.ts` (`finalSettlementPnl`), `packages/trading-store/src/futures-expiry.ts` (`settleExpiredFutures`), `data/src/gemtrade_data/realtime/alias_resolver.py` (`AliasResolver`) |
