# 07. Giao dịch cơ sở (Trading Core)

Cài đặt lõi giao dịch giả lập tài khoản cơ sở: quy tắc thị trường theo ngày hiệu lực (`packages/trading-core`), lưu trữ sổ cái kép và tài khoản/lệnh (`packages/trading-store`), API đặt/hủy/xem lệnh (`apps/api/src/trading/`), và worker khớp lệnh + thanh toán T+2 (`apps/worker/`).

## 1. Quy tắc thị trường & kiểm tra lệnh (`packages/trading-core`)

| Thành phần | File | Mô tả |
|---|---|---|
| Bảng quy tắc | `packages/trading-core/src/rule-set.ts` | `buildRuleSet` chọn bản ghi `market_rule_sets` có `effective_from <= tradingDate` mới nhất cho `HOSE`, `HNX`, `UPCOM`, `CW`, `FEES`, `MATCHING` |
| Bước giá & biên độ | `packages/trading-core/src/tick-size.ts`, `packages/trading-core/src/price-limits.ts` | `tickSizeAt`, `isOnTick`; `computePriceLimits` (HOSE ±7%, HNX ±10%, UPCoM ±15%; CW bắt buộc `reference_prices`) |
| Phí & thuế | `packages/trading-core/src/fees.ts` | `tradeFee` (15 bps), `sellTax` (10 bps), làm tròn lên đồng; `estimateBuyHold` tính trần phí theo từng lô |
| Phiên & fingerprint | `packages/trading-core/src/session.ts`, `packages/trading-core/src/fingerprint.ts` | `phaseRejection` (bảng tra pha × loại lệnh); `orderRequestFingerprint` cho idempotency BR-39 |
| Đồng hồ & T+2 | `packages/trading-core/src/market-clock.ts`, `packages/trading-core/src/settlement.ts` | `ReplayMarketClock`, `tradingDateOf` (UTC+7), `eligibleFromMs`; `settlementDate` & `dueSettlementLots` |
| Chính sách cơ sở | `packages/trading-core/src/base-policy.ts`, `packages/trading-core/src/ledger.ts` | `basePolicy` (cho phép `stock`, `etf`, `cw`), `openingPostings`, `isBalanced` |

## 2. Sổ cái kép & lưu trữ (`packages/trading-store`)

- Khóa hàng `paper_accounts` (`FOR UPDATE`, `lock_timeout = 5s`) trước mọi giao dịch tiền (`lockAccount` trong `packages/trading-store/src/accounts.ts`).
- `postJournal` (`packages/trading-store/src/journal.ts`) kiểm cân bằng trước khi ghi, idempotent theo `idempotency_key`, và cập nhật bảng chiếu `cash_balances` / `positions`. DB áp đặt cân bằng và chỉ-thêm bằng trigger (`db/migrations/20270118000003_ledger.sql`).
- `reconcileAccount` (`packages/trading-store/src/reconcile.ts`) đối chiếu tổng `ledger_postings` với `cash_balances` và `positions`.
- Thanh toán chứng khoán T+2 (`packages/trading-store/src/settlement.ts`): **đã chuyển từ P3.6 sang S5** — `settleAccount` / `settleDueSecurities` chuyển `sec.pending` có `available_on <= tradingDate` sang `sec.available` với `idempotency_key = settle:{accountId}:{tradingDate}`. **S6 P3.6 vẫn phụ trách:** job EOD Dagster (`POST /internal/jobs/{name}`, `settle-t2` gọi lại hàm này), cổ tức tiền/cổ phiếu (BR-47/48), đáo hạn CW (BR-49), hủy niêm yết (BR-50), và job đối chiếu ban đêm.

## 3. Worker khớp lệnh (`apps/worker`)

- Đọc nến 1m đóng từ stream `md:bars:1m` qua consumer group `matcher` (`apps/worker/src/matcher/bar-stream.ts`, `apps/worker/src/matcher/matcher.ts`).
- `matchOrderOnBar` / `matchMarketOrderNow` (`packages/trading-core/src/matching.ts`) và `applyBarFill` / `fillMarketOrderNow` (`apps/worker/src/matcher/apply-bar-fill.ts`, `apps/worker/src/matcher/market-order.ts`): khớp LO/MKT/ATO/ATC, giới hạn ≤ 10% khối lượng nến (BR-43), idempotent theo `fills(order_id, bar_ts)` và `ledger_journals(idempotency_key)`.
- Hết hạn lệnh cuối phiên (`apps/worker/src/matcher/expiry.ts`) sau `EXPIRY_GRACE_MS = 15000` khi nhận `session` `CLOSED` trên `sys:session`.
- `SettlementTrigger` (`apps/worker/src/settlement.ts`): chạy `settleDueSecurities` lúc khởi động (live) hoặc khi đổi ngày giao dịch (live mỗi 60 s; replay theo timestamp `sys:session`).

## 4. Bảng BR thi hành

| BR | Nội dung | File thi hành |
|---|---|---|
| BR-30 | Tài khoản cơ sở 1 tỷ VND | `packages/trading-store/src/accounts.ts` (`ensureBaseAccount`) |
| BR-32 | Sổ cái kép cân bằng, chỉ-thêm | `db/migrations/20270118000003_ledger.sql`, `packages/trading-core/src/ledger.ts`, `packages/trading-store/src/journal.ts` |
| BR-33 | Loại lệnh LO/MKT/ATO/ATC và hủy | `packages/contracts/src/trading.ts`, `apps/api/src/trading/cancel-order.ts` |
| BR-34, BR-35 | Kiểm tra phiên giao dịch | `packages/trading-core/src/session.ts` (`phaseRejection`) |
| BR-36 | Bước giá, biên độ, lô 100, phí/thuế | `packages/trading-core/src/tick-size.ts`, `price-limits.ts`, `fees.ts` |
| BR-37 | Phong tỏa khi đặt, giải tỏa khi hủy/hết hạn | `packages/trading-core/src/base-policy.ts`, `packages/trading-store/src/lifecycle.ts` |
| BR-39 | Idempotency `clientOrderId` + fingerprint | `packages/trading-core/src/fingerprint.ts`, `apps/api/src/trading/place-order.ts` |
| BR-40…45 | Quy tắc khớp nến 1m | `packages/trading-core/src/matching.ts`, `apps/worker/src/matcher/apply-bar-fill.ts`, `market-order.ts` |
| BR-46 | Thanh toán T+2, chỉ bán `sec.available` | `packages/trading-core/src/settlement.ts`, `packages/trading-store/src/settlement.ts`, `apps/worker/src/settlement.ts` |
