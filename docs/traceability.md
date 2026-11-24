# GemTrade — Ma trận truy vết

> **Cập nhật lần cuối:** 2026-11-24 · nhánh `feat/p2-s4` · PR #6 (S4: tài khoản, watchlist, realtime pipeline).
> **Quy tắc:** skill `archive-before-push` bắt buộc cập nhật file này (trạng thái, archive doc, test của các `F/BR` đã đụng) trong cùng commit `docs:` với archive. Đường dẫn đã kiểm bằng `git ls-files`/grep; ô "—" nghĩa là chưa tìm thấy code hoặc test thi hành, không phải đã đạt.
> **Chú giải:** ✅ đã có · 🟡 một phần · ⬜ chưa. Chỉ mục tài liệu: [`README.md`](README.md).

Viết tắt archive: `AW` = [accounts-and-watchlists](superpowers/archive/accounts-and-watchlists.md) · `RP` = [realtime-pipeline](superpowers/archive/realtime-pipeline.md) · `RF` = [realtime-foundation](superpowers/archive/realtime-foundation.md) · `HI` = [history-and-indicators](superpowers/archive/history-and-indicators.md) · `CO` = [charts-and-orchestration](superpowers/archive/charts-and-orchestration.md) · `DF` = [data-foundation](superpowers/archive/data-foundation.md).

## 1. Chức năng F-01…F-19

### Tài khoản, thị trường, watchlist (§3–§4)

| F | Chức năng | Phase / sprint | Trạng thái | Archive | Test chính | Ghi chú |
|---|---|---|---|---|---|---|
| F-01 | Tài khoản | P2 / S4 | 🟡 | AW | `apps/api/src/auth/routes.db.test.ts`, `apps/web/src/pages/auth/auth-pages.test.tsx`, `apps/web/e2e/account.spec.ts` | Chạy được đủ luồng; còn: lịch chạy `purgeDeletedUsers`, rate limit `/register`, Google OIDC, `trustProxy` (P8) |
| F-02 | Bảng giá realtime | P2 / S4 → P2d | 🟡 | RP | `data/tests/test_processor.py`, `data/tests/test_quote_book.py`, `data/tests/test_price_band.py`, `data/tests/test_reference_prices.py` | Có quote/bar/phiên trong Valkey; **chưa có** WS gateway (P2.6) và bảng giá UI (P2.9) |
| F-03 | Trang chi tiết mã | P1 / S3 | 🟡 | CO | `apps/web/e2e/chart.spec.ts`, `apps/web/src/pages/symbol/SymbolPage.test.tsx` | Có biểu đồ 1D/1W/1M, 8 chỉ báo; chưa có khung 1m–1h trên UI, thông tin DN/chỉ số tài chính (P6), nến 1m live (P2.9), trang CW/HĐTL |
| F-04 | Lịch sử OHLCV, giá điều chỉnh | P0–P1 / S1–S2 | ✅ | DF, HI, RP | `data/tests/test_ingest_daily.py`, `data/tests/test_refresh_daily.py`, `apps/api/src/market/routes.db.test.ts` | Nến ngày + `ohlcv_1d_raw`; `ohlcv_1m` và cagg 5m/15m/1h có từ S4 (chưa lộ qua `/bars`, xem P2d) |
| F-05 | Chỉ báo SMA, EMA, RSI, MACD | P1 / S2 | ✅ | HI, CO | `packages/indicators-ts/src/golden.test.ts`, `data/tests/test_indicator_reference.py`, `packages/contracts/src/indicators.test.ts` | Golden vectors chung TS/Python |
| F-06 | Bollinger, Stochastic, ATR, Volume MA | P1 / S2 | ✅ | HI, CO | `packages/indicators-ts/src/golden.test.ts`, `packages/indicators-ts/src/incremental.test.ts`, `data/tests/test_indicators_streams.py` | |
| F-07 | Watchlist | P2 / S4 → P2d | 🟡 | AW | `apps/api/src/watchlist/routes.db.test.ts`, `apps/web/src/watchlist/WatchlistPanel.test.tsx`, `apps/web/src/watchlist/use-watchlists.test.tsx` | REST + `If-Match` + chuông `user:{id}` xong; **đồng bộ ≤ 2 s qua WS chưa có** (P2d) |

### Giao dịch giả lập, cảnh báo, thông báo, screener, phân tích, quản trị (§6–§12)

| F | Chức năng | Phase / sprint | Trạng thái | Archive | Test chính | Ghi chú |
|---|---|---|---|---|---|---|
| F-08 | Giao dịch cổ phiếu/ETF | P3 / S5–S6 | ⬜ | — | — | |
| F-09 | Giao dịch chứng quyền | P3 / S6 | ⬜ | — | — | Danh mục CW (477 mã) đã có từ `RP` (P2.10), chưa có lệnh |
| F-10 | Giao dịch HĐTL VN30 | P4 / S6–S7 | ⬜ | — | — | Danh mục HĐTL và `VN30F1M` đã có (`RP`) |
| F-11 | Cảnh báo giá, chỉ báo | P5 / S7 | ⬜ | — | — | |
| F-12 | Thông báo in-app, email | P5 / S8 | ⬜ | — | — | `Mailer` + Mailpit mới phục vụ email xác thực (`AW`) |
| F-13 | Thông báo Telegram, Web Push | P5 / S8 | ⬜ | — | — | |
| F-14 | Screener theo chỉ số tài chính | P6 / S8–S9 | ⬜ | — | — | |
| F-15 | Screener theo tín hiệu, bộ lọc đã lưu | P6 / S9 | ⬜ | — | — | |
| F-16 | Dashboard cá nhân hóa | P6 / S9 | ⬜ | — | — | |
| F-17 | Backtest | P7 / S9–S10 | ⬜ | — | — | BR-102 còn câu hỏi mở (`HI`) |
| F-18 | Xếp hạng, thi đấu | P7 / S10 | ⬜ | — | — | Cắt đầu tiên khi trễ |
| F-19 | Quản trị | xuyên suốt | ⬜ | DF, CO | — | Mới có `job_runs` và Dagster UI; chưa có giao diện quản trị người dùng/luật |

## 2. Luật BR đã trong phạm vi (P0 → S4 phần 1)

| BR | Nội dung rút gọn | Trạng thái | Thi hành tại | Test | Ghi chú |
|---|---|---|---|---|---|
| BR-01 | Email duy nhất, mật khẩu ≥ 10, không phổ biến | ✅ | `apps/api/src/auth/password.ts`, `apps/api/src/auth/common-passwords.txt`, migration `db/migrations/20261221000003_users_email_unique_active.sql` | `apps/api/src/auth/password.test.ts`, `apps/api/src/auth/routes.db.test.ts` | Email lưu chữ thường, unique một phần (`deleted_at IS NULL`) |
| BR-02 | Chưa xác thực = quyền Khách | 🟡 | `requireVerifiedUser` trong `apps/api/src/auth/session.ts` | `apps/api/src/auth/routes.db.test.ts`, `apps/api/src/watchlist/routes.db.test.ts` | Vế "không nhận thông báo email" chờ P5 |
| BR-03 | Sai 5 lần/15 phút khóa theo email + IP | ✅ | `apps/api/src/auth/login-limiter.ts` | `apps/api/src/auth/routes.db.test.ts` | Giữ chỗ nguyên tử trước khi kiểm mật khẩu; Valkey `login_fail:{email}:{ip}`. `trustProxy` chưa bật (P8) |
| BR-04 | Phiên hết hạn sau 30 ngày không hoạt động; xem/đăng xuất từng thiết bị | ✅ | `apps/api/src/auth/session-policy.ts`, `apps/api/src/auth/session.ts` | `apps/api/src/auth/session-policy.test.ts`, `apps/api/src/auth/routes.db.test.ts` | UI: `apps/web/src/pages/account/SessionList.tsx` |
| BR-05 | Xóa tài khoản: xóa dữ liệu ≤ 7 ngày, ẩn danh kết quả thi đấu | 🟡 | `apps/api/src/auth/purge.ts` (`purgeDeletedUsers`) | `apps/api/src/auth/routes.db.test.ts` | **Chưa có lịch chạy purge** (P8); ẩn danh "Người dùng đã xóa" chờ thi đấu (P7) |
| BR-06 | Nickname công khai, đổi 1 lần/30 ngày, không lộ email | ✅ | `apps/api/src/auth/routes.ts`, `packages/contracts/src/auth.ts` | `apps/api/src/auth/routes.db.test.ts` | Hiển thị trên bảng xếp hạng chờ P7. `RETENTION_DAYS` dùng chung với BR-04 (tách sau) |
| BR-07 | Đồng ý điều khoản | ✅ | `packages/contracts/src/auth.ts` (`acceptTerms`), `apps/api/src/auth/routes.ts` | `packages/contracts/src/auth.test.ts`, `apps/web/src/pages/auth/auth-pages.test.tsx` | Lưu `terms_accepted_at`; nội dung điều khoản rà ở P8.5 |
| BR-10 | ≤ 10 watchlist, ≤ 100 mã | ✅ | `apps/api/src/watchlist/routes.ts`, `packages/contracts/src/watchlist.ts` | `apps/api/src/watchlist/routes.db.test.ts` | Giới hạn 10 giữ được khi đồng thời (`FOR UPDATE`) |
| BR-11 | Đồng bộ ≤ 2 s, bản mới nhất thắng | 🟡 | `apps/api/src/watchlist/routes.ts` (`If-Match`/412), `apps/api/src/watchlist/publish.ts`, `apps/web/src/watchlist/use-watchlists.ts` | `apps/api/src/watchlist/routes.db.test.ts`, `apps/web/src/watchlist/use-watchlists.test.tsx` | Mới có khóa lạc quan + chuông `user:{id}`; **≤ 2 s đa tab cần WS (P2d)**; chưa đo |
| BR-12 | Mã hủy niêm yết/đáo hạn đánh dấu "không còn giao dịch", không xóa | ✅ | `apps/api/src/watchlist/queries.ts` (`tradable`), `data/src/gemtrade_data/jobs/derivatives_catalog.py` | `apps/api/src/watchlist/routes.db.test.ts`, `data/tests/test_derivatives_catalog.py` | HĐTL đáo hạn tính theo `last_trading_date`; CW biến mất khỏi DNSE → `delisted` |
| BR-20 | Nến ngày từ 2015; nến 1 phút ≥ 1 năm | 🟡 | `data/src/gemtrade_data/jobs/ingest_daily.py` | `data/tests/test_ingest_daily.py` | Không có mốc 2015 cố định trong code (do tham số `ingest-daily`); chưa kiểm backfill 2015 hay retention 1m, nên không khẳng định đủ |
| BR-21 | Dùng giá điều chỉnh; lưu giá gốc | ✅ | `data/src/gemtrade_data/jobs/refresh_daily.py`, `db/migrations/20261207000002_adjustments.sql` | `data/tests/test_refresh_daily.py` | `ohlcv_1d_raw` + `adjustment_events`; Dagster `nightly_eod` |
| BR-22 | Phái sinh/CW không có giá điều chỉnh; chuỗi `VN30F1M` | 🟡 | `db/migrations/20261222000003_vn30f1m_view.sql` (`continuous_futures_on`), `data/src/gemtrade_data/jobs/derivatives_catalog.py` | `data/tests/test_derivatives_catalog.py` | `VN30F1M` tính từ ngày; ingestor resolve một lần lúc khởi động (restart sau kỳ đáo hạn); `ingest-daily` loại CW/HĐTL; biểu đồ HĐTL trên web chưa có |
| BR-23 | Nến đang hình thành realtime; nến ngày chốt sau phiên ≤ 16:00 | 🟡 | `data/src/gemtrade_data/realtime/bar_builder.py`, `data/src/gemtrade_data/orchestration/definitions.py` (`nightly_eod` 16:00) | `data/tests/test_bar_builder.py`, `data/tests/test_orchestration.py` | Nến 1m live chưa lên web (P2.9) |
| BR-24 | Một chỉ báo cùng giá trị ở mọi nơi (≤ 1e-6) | 🟡 | `packages/indicators-ts/src/`, `data/src/gemtrade_data/indicators/streams.py`, `data/src/gemtrade_data/indicators/golden.py` | `packages/indicators-ts/src/golden.test.ts`, `data/tests/test_indicator_reference.py`, `apps/web/e2e/chart.spec.ts` | Biểu đồ + Python đã khớp; screener, cảnh báo, backtest chưa có |
| BR-25 | Ẩn chỉ báo khi chưa đủ warm-up | ✅ | `packages/indicators-ts/src/warmup.ts`, `apps/web/src/chart-data/indicators.ts` | `apps/web/src/chart-data/chart-data.test.ts`, `packages/indicators-ts/src/golden.test.ts` | |

**Chưa trong phạm vi (⬜ chưa làm), theo phase:** BR-30…32, BR-33…39, BR-40…45, BR-46…50 (P3, S5–S6) · BR-51…55 (P4, S6–S7) · BR-60…66 (P5, S7) · BR-70…74 (P5, S8) · BR-80…85 (P6, S8–S9) · BR-90…96 (P6–P7, S9–S10) · BR-100…107 (P7, S9–S10). BR-102 có câu hỏi mở về cộng cổ tức trên giá điều chỉnh (xem `HI`).

## 3. Chưa có / còn treo

**P2d (phần còn lại của S4)**
- P2.6 WS gateway: kiểm `Origin` ở upgrade `/ws`, gọi `resolveSession`, `invalidateWatchlists` khi nhận `watchlist_changed` (`AW`, `RP`).
- P2.9 Bảng giá ảo hóa, nến 1m live, trang CW/HĐTL, endpoint `/quotes` (`RP`).
- P2.11 Đo lại RAM với replay ×10 và bốn service realtime; đo throughput ingestor dưới tải thật.
- Đo độ trễ nguồn → trình duyệt p95 ≤ 1,5 s (SLO ở architecture §5.7.5) và đồng bộ watchlist ≤ 2 s: cần gateway.

**Kiểm chứng DNSE live (phiên giao dịch kế tiếp, từ 2026-11-25)** (`RP`, notes `p2-dnse-stream.md`)
- Chạy lại spike live: `side`, độ trễ `ts`, `VOLUME_UNIT`, đơn vị chỉ số, bảng pha phiên (kể cả HNX/UPCoM 14:45), mất kết nối giữa phiên, độ tươi của `rest_poll`; sau đó thêm mục ATC vào notes.
- Chạy `seed-reference --date <ngày>` trước 09:07 (hoặc lịch Dagster 06:00).
- Bộ sửa cuối của `RP` (commit `a1954ce..6cfe394`) **chưa chạy test**; lần chạy xanh gần nhất ở `69ca36a`.

**P8 (triển khai)** (`AW`, `RP`)
- `trustProxy`, rate limit `/register` và `/forgot-password`, cookie `Secure`/biến môi trường production, lịch `purgeDeletedUsers` hằng ngày, nhà cung cấp email thật, Google OIDC.
- Ingestor/seed chạy giờ cố định, quota DNSE theo process, `XAUTOCLAIM` cho consumer chết, adapter SSI trên VPS IP cố định, tải bronze lên R2, structlog, resolve lại `VN30F1M` hằng ngày.
