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
| Chính sách cơ sở | `packages/trading-core/src/base-policy.ts`, `packages/trading-core/src/ledger.ts` | `basePolicy` (cho phép `stock`, `etf`, `cw`), `openingPostings`, `isBalanced`; lệnh mua khớp ở giá > `hold_price` → `FillAboveHoldPriceError` (không bao giờ trừ quá tiền phong tỏa) |
| Phiên mở cửa ATO | `packages/trading-core/src/auction.ts` | `atoAuctionBarStartMs` (nến 09:15 giờ VN chứa các lệnh khớp ATO của HOSE), `isAtoLapsedAt` (sau nến đó lệnh ATO hết hiệu lực) |

## 2. Sổ cái kép & lưu trữ (`packages/trading-store`)

- Khóa hàng `paper_accounts` (`FOR UPDATE`, `lock_timeout = 5s`) trước mọi giao dịch tiền (`lockAccount` trong `packages/trading-store/src/accounts.ts`).
- `postJournal` (`packages/trading-store/src/journal.ts`) kiểm cân bằng trước khi ghi, idempotent theo `idempotency_key`, và cập nhật bảng chiếu `cash_balances` / `positions`. DB áp đặt cân bằng và chỉ-thêm bằng trigger (`db/migrations/20270118000003_ledger.sql`).
- `reconcileAccount` (`packages/trading-store/src/reconcile.ts`) đối chiếu tổng `ledger_postings` với `cash_balances` và `positions`, và đối chiếu số đã phong tỏa với lệnh đang mở: Σ `held_cash_remaining` của lệnh mua mở = `cash.held` (bucket báo lỗi `orders.held_cash`), Σ khối lượng chưa khớp của lệnh bán mở = `sec.held` theo mã (`orders.held_qty`).
- Index `ledger_journals_account` trên `ledger_journals(account_id)` (`db/migrations/20270118000004_ledger_journals_account_index.sql`) cho cascade xóa người dùng (BR-05) và truy vấn theo tài khoản.
- Thanh toán chứng khoán T+2 (`packages/trading-store/src/settlement.ts`): `settleAccount` / `settleDueSecurities` chuyển `sec.pending` có `available_on <= tradingDate` sang `sec.available` với `idempotency_key = settle:{accountId}:{tradingDate}`.
- **Job EOD HTTP (`apps/worker/src/eod/server.ts`, `apps/worker/src/eod/jobs.ts`)**: mở trên `INTERNAL_JOBS_PORT` (8091), xác thực Bearer `INTERNAL_JOBS_TOKEN`, chống chạy trùng (`409 JOB_ALREADY_RUNNING`): `settle-t2`, `corporate-actions` (BR-47/48: cổ tức tiền trừ thuế 5% vào ngày thanh toán theo snapshot EOD `ex_date - 1`, cổ tức cổ phiếu/thưởng cộng `sec.pending` mở khóa sau 20 phiên và pha loãng `avg_cost`), `expire-instruments` (BR-49/50: đáo hạn CW theo bình quân 5 phiên đóng cửa mã cơ sở trước đáo hạn trừ thuế 10 bps, hết hạn lệnh mở mã `delisted`), và `reconcile-ledger` (kiểm tra tổng sổ cái vs projection).
- **Đặt lại tài khoản (`apps/api/src/trading/reset-account.ts`, `packages/trading-store/src/accounts.ts`, BR-31)**: đóng giai đoạn cũ (chỉ đọc), hủy lệnh chờ, tạo giai đoạn mới `BASE_INITIAL_CASH = 1_000_000_000`, khóa đặt lại 7 ngày (`429 ACCOUNT_RESET_TOO_SOON`).

## 3. Worker khớp lệnh (`apps/worker`)

- Đọc nến 1m đóng từ stream `md:bars:1m` qua consumer group `matcher` (`apps/worker/src/matcher/bar-stream.ts`, `apps/worker/src/matcher/matcher.ts`). Mỗi entry được XACK ngay sau khi xử lý xong. Entry đang chờ đã bị `MAXLEN` cắt khỏi stream (XREADGROUP trả `fields = null`) được ghi log và ack.
- `matchOrderOnBar` / `matchMarketOrderNow` (`packages/trading-core/src/matching.ts`) và `applyBarFill` / `fillMarketOrderNow` (`apps/worker/src/matcher/apply-bar-fill.ts`, `apps/worker/src/matcher/market-order.ts`): khớp LO/MKT/ATO/ATC, giới hạn ≤ 10% khối lượng nến (BR-43), idempotent theo `fills(order_id, bar_ts)` và `ledger_journals(idempotency_key)`.
- Giá khớp ATO (`bar.open`) và ATC (`bar.close`) được kẹp trong `[floor, ceil]` của ngày. Lệnh mua ATO/ATC phong tỏa ở giá trần, nên giá khớp không bao giờ vượt giá phong tỏa.
- **Vòng đời lệnh ATO (phán quyết I8, 2026-11-28):** lệnh ATO chỉ khớp trên nến 09:15 giờ VN, là nến chứa các lệnh khớp phiên mở cửa của HOSE (DNSE đóng dấu 09:15:01). Lệnh chưa khớp hết hạn và được giải tỏa khi thị trường rời phiên ATO. Có hai đường: (1) nến đầu tiên của mã có thời điểm bắt đầu sau 09:15; (2) sự kiện `session` `CONT` của sàn, xử lý sau `AUCTION_SETTLE_MS` = 60 s + 15 s để nến 09:15 kịp đóng và được drain. Lệnh ATO không bao giờ khớp trên nến phiên liên tục. ATC không đổi: hết hạn khi `CLOSED`.
- Hết hạn lệnh cuối phiên (`apps/worker/src/matcher/expiry.ts`): khi nhận `session` `CLOSED` trên `sys:session`, sau `EXPIRY_GRACE_MS = 15000` worker drain stream rồi cho hết hạn mọi lệnh mở của sàn. Thời gian chờ chạy bằng timer, không nằm trong hàng đợi tuần tự, nên không làm chậm lệnh MKT và nhịp thanh toán.
- Xử lý lỗi: chỉ lỗi tạm thời (`AccountLockTimeout`, mất kết nối DB, SQLSTATE `08xxx`/`53300`/`57P0x`/`40001`/`40P01`/`55P03`) mới để entry chưa ack và đọc lại (`apps/worker/src/matcher/retryable.ts`). Lỗi xác định của một lệnh được ghi log kèm `orderId` và nến, lệnh đó bị bỏ qua ở nến này còn các lệnh và mã khác vẫn khớp. Sau 3 lần lỗi, lệnh bị cách ly đến khi khởi động lại; nó vẫn mở và hết hạn cuối phiên (`apps/worker/src/matcher/order-failures.ts`).
- Thông điệp `trade:orders`, `sys:session` và `quote:{sym}` sai JSON hoặc sai schema được ghi log và bỏ qua (`apps/worker/src/safe-json.ts`). Bộ nhớ đệm quy tắc theo ngày bỏ promise bị reject để thử lại ở nến sau (`apps/worker/src/rules-memo.ts`).
- `SettlementTrigger` (`apps/worker/src/settlement.ts`): chạy `settleDueSecurities` lúc khởi động (live) hoặc khi đổi ngày giao dịch (live mỗi 60 s qua `apps/worker/src/settlement-timer.ts`, lỗi được log; replay theo timestamp `sys:session`). Các lần chạy không chồng nhau. Lời gọi đến trong lúc đang chạy sẽ chờ rồi kiểm tra lại ngày của chính nó, nên không bỏ sót việc đổi ngày.

## 3a. API lệnh (`apps/api/src/trading/`)

- Đặt lệnh (`place-order.ts`): trong transaction đã khóa tài khoản, việc tra `(accountId, clientOrderId)` chạy **trước** mọi kiểm tra của yêu cầu mới (Ruling 5). Lặp lại cùng fingerprint → 200 kèm lệnh cũ, kể cả khi mã đã bị tạm ngừng hoặc ngày mới không có biên độ. Khóa dùng lại với nội dung khác → 409 `ORDER_IDEMPOTENCY_KEY_REUSED`, kể cả khi mã không tồn tại. Ngữ cảnh mã/quy tắc/biên độ vẫn tải trước bên ngoài khóa, nhưng lỗi của nó chỉ được trả sau bước tra cứu.
- Hủy lệnh (`cancel-order.ts`): chỉ khóa hàng `orders` thuộc tài khoản đã khóa (`lockAccountOrder`). Lệnh của tài khoản khác → 404 mà không chạm vào khóa hàng của lệnh đó.

## 4. Bảng BR thi hành

| BR | Nội dung | File thi hành |
|---|---|---|
| BR-30 | Tài khoản cơ sở 1 tỷ VND | `packages/trading-store/src/accounts.ts` (`ensureBaseAccount`) |
| BR-31 | Đặt lại tài khoản cơ sở về 1 tỷ VND, khóa 7 ngày, giữ giai đoạn cũ | `packages/trading-store/src/accounts.ts`, `apps/api/src/trading/reset-account.ts` |
| BR-32 | Sổ cái kép cân bằng, chỉ-thêm | `db/migrations/20270118000003_ledger.sql`, `packages/trading-core/src/ledger.ts`, `packages/trading-store/src/journal.ts` |
| BR-33 | Loại lệnh LO/MKT/ATO/ATC và hủy; ATO hết hạn khi rời phiên ATO | `packages/contracts/src/trading.ts`, `packages/trading-core/src/auction.ts`, `apps/api/src/trading/cancel-order.ts`, `apps/worker/src/matcher/expiry.ts` |
| BR-34, BR-35 | Kiểm tra phiên giao dịch | `packages/trading-core/src/session.ts` (`phaseRejection`) |
| BR-36 | Bước giá, biên độ, lô 100, phí/thuế | `packages/trading-core/src/tick-size.ts`, `price-limits.ts`, `fees.ts` |
| BR-37 | Phong tỏa khi đặt, giải tỏa khi hủy/hết hạn; không trừ quá số phong tỏa | `packages/trading-core/src/base-policy.ts`, `packages/trading-store/src/lifecycle.ts`, `packages/trading-store/src/reconcile.ts` |
| BR-38 | Sửa lệnh = hủy + đặt lại | Không có route sửa; `apps/api/src/trading/cancel-order.ts` + `place-order.ts` |
| BR-39 | Idempotency `clientOrderId` + fingerprint | `packages/trading-core/src/fingerprint.ts`, `apps/api/src/trading/place-order.ts` |
| BR-40…45 | Quy tắc khớp nến 1m (BR-42: ATO chỉ trên nến 09:15, giá ATO/ATC kẹp biên độ) | `packages/trading-core/src/matching.ts`, `packages/trading-core/src/auction.ts`, `apps/worker/src/matcher/apply-bar-fill.ts`, `market-order.ts` |
| BR-46 | Thanh toán T+2, chỉ bán `sec.available` | `packages/trading-core/src/settlement.ts`, `packages/trading-store/src/settlement.ts`, `apps/worker/src/settlement.ts` |
| BR-47 | Cổ tức tiền mặt (thuế 5%) trả vào ngày thanh toán cho người giữ cuối `ex_date - 1` | `packages/trading-core/src/corporate-actions.ts`, `packages/trading-store/src/corporate-actions.ts` |
| BR-48 | Cổ tức cổ phiếu / thưởng cộng `sec.pending`, mở khóa +20 phiên, pha loãng `avg_cost` | `packages/trading-core/src/corporate-actions.ts`, `packages/trading-store/src/corporate-actions.ts` |
| BR-49 | Đáo hạn CW (bình quân 5 phiên mã cơ sở − giá thực hiện, trừ thuế 10 bps) | `packages/trading-core/src/warrant-expiry.ts`, `packages/trading-store/src/warrant-expiry.ts` |
| BR-50 | Hủy niêm yết: đóng băng vị thế theo `lastClose`, hết hạn lệnh mở, cấm bán | `apps/worker/src/eod/jobs.ts`, `apps/api/src/trading/place-order.ts`, `apps/web/src/trading/portfolio.ts` |
