# GemTrade — Ma trận truy vết

> **Cập nhật lần cuối:** 2026-11-28 · nhánh `feat/p2-s4` · PR #6 (S4: tài khoản, watchlist, realtime pipeline, WS gateway, bảng giá `/board`, nến 1m live, trang CW/HĐTL). Các sửa review P2d (`01bf7a5`…`40f8b41`) đã vào code và toàn bộ bộ test chạy xanh tại `8b569a5`; RAM/FPS P2.11 đã đo lại 2026-11-28 (`docs/superpowers/notes/p2-ram-remeasure.md`). 🟡 còn lại là phần chưa kiểm chứng thật (DNSE live), chuyển sang S5 thành P2.0b; P2d ở PR #8.
> **Quy tắc:** skill `archive-before-push` bắt buộc cập nhật file này (trạng thái, archive doc, test của các `F/BR` đã đụng) trong cùng commit `docs:` với archive. Đường dẫn đã kiểm bằng `git ls-files`/grep; ô "—" nghĩa là chưa tìm thấy code hoặc test thi hành, không phải đã đạt.
> **Chú giải:** ✅ đã có · 🟡 một phần · ⬜ chưa. Chỉ mục tài liệu: [`README.md`](README.md).

SRS: cột cuối trỏ tới file [`srs/`](srs/README.md) mô tả hiện trạng của module thi hành mục đó.

Viết tắt archive: `GP` = [gateway-and-price-board](superpowers/archive/gateway-and-price-board.md) · `AW` = [accounts-and-watchlists](superpowers/archive/accounts-and-watchlists.md) · `RP` = [realtime-pipeline](superpowers/archive/realtime-pipeline.md) · `RF` = [realtime-foundation](superpowers/archive/realtime-foundation.md) · `HI` = [history-and-indicators](superpowers/archive/history-and-indicators.md) · `CO` = [charts-and-orchestration](superpowers/archive/charts-and-orchestration.md) · `DF` = [data-foundation](superpowers/archive/data-foundation.md).

## 1. Chức năng F-01…F-19

### Tài khoản, thị trường, watchlist (§3–§4)

| F | Chức năng | Phase / sprint | Trạng thái | Archive | Test chính | Ghi chú | SRS |
|---|---|---|---|---|---|---|---|
| F-01 | Tài khoản | P2 / S4 | 🟡 | AW | `apps/api/src/auth/routes.db.test.ts`, `apps/web/src/pages/auth/auth-pages.test.tsx`, `apps/web/e2e/account.spec.ts` | Chạy được đủ luồng; còn: lịch chạy `purgeDeletedUsers`, rate limit `/register`, Google OIDC; khoá đăng nhập theo IP từ `TRUST_PROXY` (chỉ tin header từ proxy trong danh sách), test mới chưa chạy | [05](srs/05-accounts-watchlists.md), [04](srs/04-api-and-contracts.md) |
| F-02 | Bảng giá realtime | P2 / S4 | 🟡 | RP, GP | `apps/api/src/ws/gateway.db.test.ts`, `apps/api/src/market/routes.db.test.ts`, `apps/api/src/ws/origin-check.test.ts`, `apps/api/src/client-ip.test.ts`, `apps/api/src/market/ttl-cache.test.ts`, `apps/web/src/pages/board/BoardTable.test.tsx`, `apps/web/src/realtime/ws-client.test.tsx`, `apps/web/e2e/realtime.spec.ts` | WS gateway `/ws?v=1` (gộp 1 frame/s; Origin 403 trước nâng cấp, khung ≤ 16 KiB, lệnh qua `clientMessageSchema`, lỗi bất ngờ đóng 1011, `TRUST_PROXY`), `/api/v1/quotes`, `/api/v1/session` (cache 5 s + `SCAN`), bảng giá ảo hóa `/board` (client diff 200 ms, 10 lệnh/s, replay `rate_limited`). RAM/FPS (technical-design §9 #3/#4) đo lại 2026-11-28 với replay ngày VN ×10, 20 socket khách: tổng server ~2,4 GiB trong ngân sách 8 GB (riêng `ingestor + archiver` 536 MiB > dòng 300 MiB), bảng 434 dòng 60 FPS (`docs/superpowers/notes/p2-ram-remeasure.md`). Còn 🟡: kiểm chứng DNSE live chuyển sang S5 (P2.0b) | [03](srs/03-realtime.md), [04](srs/04-api-and-contracts.md), [06](srs/06-web.md) |
| F-03 | Trang chi tiết mã | P1–P2 / S3–S4 | 🟡 | CO, GP | `apps/web/e2e/chart.spec.ts`, `apps/web/e2e/realtime.spec.ts`, `apps/web/src/pages/symbol/SymbolPage.test.tsx`, `apps/web/src/pages/symbol/InstrumentInfo.test.tsx` | Có biểu đồ 1m/5m/15m/1h/1D/1W/1M, 8 chỉ báo, nến 1m live + gap-fill khi reconnect, thông tin CW (ITM/ATM/OTM) & HĐTL (basis vs VN30); còn thiếu thông tin DN/chỉ số tài chính cơ bản (P6) | [06](srs/06-web.md), [04](srs/04-api-and-contracts.md) |
| F-04 | Lịch sử OHLCV, giá điều chỉnh | P0–P2 / S1–S4 | ✅ | DF, HI, RP, GP | `data/tests/test_ingest_daily.py`, `data/tests/test_refresh_daily.py`, `apps/api/src/market/routes.db.test.ts` | Nến ngày + `ohlcv_1d_raw`; `ohlcv_1m` và cagg 5m/15m/1h lộ qua `GET /api/v1/bars` (`tf=1m..1M`, `from`, `to`, `VN30F1M`) | [02](srs/02-data-plane.md), [04](srs/04-api-and-contracts.md) |
| F-05 | Chỉ báo SMA, EMA, RSI, MACD | P1 / S2 | ✅ | HI, CO | `packages/indicators-ts/src/golden.test.ts`, `data/tests/test_indicator_reference.py`, `packages/contracts/src/indicators.test.ts` | Golden vectors chung TS/Python | [02](srs/02-data-plane.md), [06](srs/06-web.md) |
| F-06 | Bollinger, Stochastic, ATR, Volume MA | P1 / S2 | ✅ | HI, CO | `packages/indicators-ts/src/golden.test.ts`, `packages/indicators-ts/src/incremental.test.ts`, `data/tests/test_indicators_streams.py` | | [02](srs/02-data-plane.md), [06](srs/06-web.md) |
| F-07 | Watchlist | P2 / S4 | ✅ | AW, GP | `apps/api/src/watchlist/routes.db.test.ts`, `apps/web/src/watchlist/WatchlistPanel.test.tsx`, `apps/web/src/watchlist/use-watchlists.test.tsx`, `apps/web/e2e/realtime.spec.ts` | REST + `If-Match`/412 + chuông `user:{id}` qua `/ws` + refetch đa tab ≤ 2 s | [05](srs/05-accounts-watchlists.md), [04](srs/04-api-and-contracts.md), [06](srs/06-web.md) |

### Giao dịch giả lập, cảnh báo, thông báo, screener, phân tích, quản trị (§6–§12)

| F | Chức năng | Phase / sprint | Trạng thái | Archive | Test chính | Ghi chú | SRS |
|---|---|---|---|---|---|---|---|
| F-08 | Giao dịch cổ phiếu/ETF | P3 / S5–S6 | ⬜ | — | — | | — |
| F-09 | Giao dịch chứng quyền | P3 / S6 | ⬜ | — | — | Danh mục CW (477 mã) đã có từ `RP` (P2.10), chưa có lệnh | — |
| F-10 | Giao dịch HĐTL VN30 | P4 / S6–S7 | ⬜ | — | — | Danh mục HĐTL và `VN30F1M` đã có (`RP`) | — |
| F-11 | Cảnh báo giá, chỉ báo | P5 / S7 | ⬜ | — | — | | — |
| F-12 | Thông báo in-app, email | P5 / S8 | ⬜ | — | — | `Mailer` + Mailpit mới phục vụ email xác thực (`AW`) | — |
| F-13 | Thông báo Telegram, Web Push | P5 / S8 | ⬜ | — | — | | — |
| F-14 | Screener theo chỉ số tài chính | P6 / S8–S9 | ⬜ | — | — | | — |
| F-15 | Screener theo tín hiệu, bộ lọc đã lưu | P6 / S9 | ⬜ | — | — | | — |
| F-16 | Dashboard cá nhân hóa | P6 / S9 | ⬜ | — | — | | — |
| F-17 | Backtest | P7 / S9–S10 | ⬜ | — | — | BR-102 còn câu hỏi mở (`HI`) | — |
| F-18 | Xếp hạng, thi đấu | P7 / S10 | ⬜ | — | — | Cắt đầu tiên khi trễ | — |
| F-19 | Quản trị | xuyên suốt | ⬜ | DF, CO | — | Mới có `job_runs` và Dagster UI; chưa có giao diện quản trị người dùng/luật | — |

## 2. Luật BR đã trong phạm vi (P0 → S4 phần 1)

| BR | Nội dung rút gọn | Trạng thái | Thi hành tại | Test | Ghi chú | SRS |
|---|---|---|---|---|---|---|
| BR-01 | Email duy nhất, mật khẩu ≥ 10, không phổ biến | ✅ | `apps/api/src/auth/password.ts`, `apps/api/src/auth/common-passwords.txt`, migration `db/migrations/20261221000003_users_email_unique_active.sql` | `apps/api/src/auth/password.test.ts`, `apps/api/src/auth/routes.db.test.ts` | Email lưu chữ thường, unique một phần (`deleted_at IS NULL`) | [05](srs/05-accounts-watchlists.md) |
| BR-02 | Chưa xác thực = quyền Khách | 🟡 | `requireVerifiedUser` trong `apps/api/src/auth/session.ts` | `apps/api/src/auth/routes.db.test.ts`, `apps/api/src/watchlist/routes.db.test.ts` | Vế "không nhận thông báo email" chờ P5 | [05](srs/05-accounts-watchlists.md) |
| BR-03 | Sai 5 lần/15 phút khóa theo email + IP | ✅ | `apps/api/src/auth/login-limiter.ts` | `apps/api/src/auth/routes.db.test.ts` | Giữ chỗ nguyên tử trước khi kiểm mật khẩu; Valkey `login_fail:{email}:{ip}`. IP lấy từ `createClientIpResolver` (`client-ip.ts`): header `CF-Connecting-IP`/`X-Forwarded-For` chỉ được tin khi peer socket là proxy trong `TRUST_PROXY`; test chống xoay `X-Forwarded-For` trong `routes.db.test.ts` chưa chạy | [05](srs/05-accounts-watchlists.md) |
| BR-04 | Phiên hết hạn sau 30 ngày không hoạt động; xem/đăng xuất từng thiết bị | ✅ | `apps/api/src/auth/session-policy.ts`, `apps/api/src/auth/session.ts` | `apps/api/src/auth/session-policy.test.ts`, `apps/api/src/auth/routes.db.test.ts` | UI: `apps/web/src/pages/account/SessionList.tsx` | [05](srs/05-accounts-watchlists.md) |
| BR-05 | Xóa tài khoản: xóa dữ liệu ≤ 7 ngày, ẩn danh kết quả thi đấu | 🟡 | `apps/api/src/auth/purge.ts` (`purgeDeletedUsers`) | `apps/api/src/auth/routes.db.test.ts` | **Chưa có lịch chạy purge** (P8); ẩn danh "Người dùng đã xóa" chờ thi đấu (P7) | [05](srs/05-accounts-watchlists.md) |
| BR-06 | Nickname công khai, đổi 1 lần/30 ngày, không lộ email | ✅ | `apps/api/src/auth/routes.ts`, `packages/contracts/src/auth.ts` | `apps/api/src/auth/routes.db.test.ts` | Hiển thị trên bảng xếp hạng chờ P7. `RETENTION_DAYS` dùng chung với BR-04 (tách sau) | [05](srs/05-accounts-watchlists.md) |
| BR-07 | Đồng ý điều khoản | ✅ | `packages/contracts/src/auth.ts` (`acceptTerms`), `apps/api/src/auth/routes.ts` | `packages/contracts/src/auth.test.ts`, `apps/web/src/pages/auth/auth-pages.test.tsx` | Lưu `terms_accepted_at`; nội dung điều khoản rà ở P8.5 | [05](srs/05-accounts-watchlists.md) |
| BR-10 | ≤ 10 watchlist, ≤ 100 mã | ✅ | `apps/api/src/watchlist/routes.ts`, `packages/contracts/src/watchlist.ts` | `apps/api/src/watchlist/routes.db.test.ts` | Giới hạn 10 giữ được khi đồng thời (`FOR UPDATE`) | [05](srs/05-accounts-watchlists.md) |
| BR-11 | Đồng bộ ≤ 2 s, bản mới nhất thắng | ✅ | `apps/api/src/watchlist/routes.ts` (`If-Match`/412), `apps/api/src/watchlist/publish.ts`, `apps/api/src/ws/gateway.ts`, `apps/web/src/watchlist/use-watchlists.ts` | `apps/api/src/watchlist/routes.db.test.ts`, `apps/api/src/ws/gateway.db.test.ts`, `apps/web/src/watchlist/use-watchlists.test.tsx`, `apps/web/e2e/realtime.spec.ts` | Khóa lạc quan + chuông `user:{id}` qua `/ws` + E2E đồng bộ 2 tab trong ≤ 2 s | [05](srs/05-accounts-watchlists.md), [04](srs/04-api-and-contracts.md), [06](srs/06-web.md) |
| BR-12 | Mã hủy niêm yết/đáo hạn đánh dấu "không còn giao dịch", không xóa | ✅ | `apps/api/src/watchlist/queries.ts` (`tradable`), `data/src/gemtrade_data/jobs/derivatives_catalog.py` | `apps/api/src/watchlist/routes.db.test.ts`, `data/tests/test_derivatives_catalog.py` | HĐTL đáo hạn tính theo `last_trading_date`; CW biến mất khỏi DNSE → `delisted` | [05](srs/05-accounts-watchlists.md) |
| BR-20 | Nến ngày từ 2015; nến 1 phút ≥ 1 năm | 🟡 | `data/src/gemtrade_data/jobs/ingest_daily.py` | `data/tests/test_ingest_daily.py` | Không có mốc 2015 cố định trong code (do tham số `ingest-daily`); chưa kiểm backfill 2015 hay retention 1m, nên không khẳng định đủ | [02](srs/02-data-plane.md) |
| BR-21 | Dùng giá điều chỉnh; lưu giá gốc | ✅ | `data/src/gemtrade_data/jobs/refresh_daily.py`, `db/migrations/20261207000002_adjustments.sql` | `data/tests/test_refresh_daily.py` | `ohlcv_1d_raw` + `adjustment_events`; Dagster `nightly_eod` | [02](srs/02-data-plane.md) |
| BR-22 | Phái sinh/CW không có giá điều chỉnh; chuỗi `VN30F1M` | 🟡 | `db/migrations/20261222000003_vn30f1m_view.sql` (`continuous_futures_on`), `data/src/gemtrade_data/jobs/derivatives_catalog.py`, `apps/api/src/market/queries.ts` (`liveSymbol`), `apps/api/src/market/quotes.ts` (alias trong `/quotes`), `packages/contracts/src/market.ts`, `apps/web/src/pages/symbol/InstrumentInfo.tsx` | `data/tests/test_derivatives_catalog.py`, `apps/api/src/market/routes.db.test.ts`, `apps/web/src/pages/symbol/InstrumentInfo.test.tsx` | `VN30F1M` resolve trên `/bars`, `/instruments/:symbol` (kèm `liveSymbol`) và `/quotes`; web subscribe theo `liveSymbol`. Sửa I-7 (`e4000c7`) **chưa chạy test** (cases `liveSymbol` mới trong `routes.db.test.ts`/`InstrumentInfo.test.tsx`) | [02](srs/02-data-plane.md), [04](srs/04-api-and-contracts.md), [06](srs/06-web.md) |
| BR-23 | Nến đang hình thành realtime; nến ngày chốt sau phiên ≤ 16:00 | 🟡 | `data/src/gemtrade_data/realtime/bar_builder.py`, `data/src/gemtrade_data/orchestration/definitions.py` (`nightly_eod` 16:00), `apps/web/src/pages/symbol/use-live-candles.ts`, `apps/web/src/realtime/market-store.ts` (≤ 400 nến đóng), `apps/web/src/chart/chart-time.ts` (UTC+7) | `data/tests/test_bar_builder.py`, `data/tests/test_orchestration.py`, `apps/web/src/pages/symbol/use-live-candles.test.ts`, `apps/web/src/chart/chart-time.test.ts`, `apps/web/e2e/realtime.spec.ts` | Nến 1m live trên `/symbol/$symbol?tf=1m` + gap-fill khi reconnect. Sửa N-I1/N-I2 (giờ VN, không mất nến đóng) đã có test xanh; chú giải biểu đồ hiện giờ nến trong ngày theo giờ VN `dd/MM HH:mm`. Còn 🟡: nến 1m live chưa kiểm chứng với phiên DNSE thật | [03](srs/03-realtime.md), [06](srs/06-web.md) |
| BR-24 | Một chỉ báo cùng giá trị ở mọi nơi (≤ 1e-6) | 🟡 | `packages/indicators-ts/src/`, `data/src/gemtrade_data/indicators/streams.py`, `data/src/gemtrade_data/indicators/golden.py` | `packages/indicators-ts/src/golden.test.ts`, `data/tests/test_indicator_reference.py`, `apps/web/e2e/chart.spec.ts` | Biểu đồ + Python đã khớp; screener, cảnh báo, backtest chưa có | [02](srs/02-data-plane.md), [06](srs/06-web.md) |
| BR-25 | Ẩn chỉ báo khi chưa đủ warm-up | ✅ | `packages/indicators-ts/src/warmup.ts`, `apps/web/src/chart-data/indicators.ts` | `apps/web/src/chart-data/chart-data.test.ts`, `packages/indicators-ts/src/golden.test.ts` | | [02](srs/02-data-plane.md), [06](srs/06-web.md) |

**Chưa trong phạm vi (⬜ chưa làm), theo phase:** BR-30…32, BR-33…39, BR-40…45, BR-46…50 (P3, S5–S6) · BR-51…55 (P4, S6–S7) · BR-60…66 (P5, S7) · BR-70…74 (P5, S8) · BR-80…85 (P6, S8–S9) · BR-90…96 (P6–P7, S9–S10) · BR-100…107 (P7, S9–S10). BR-102 có câu hỏi mở về cộng cổ tức trên giá điều chỉnh (xem `HI`).

## 3. Chưa có / còn treo

**Kiểm chứng DNSE live (S5, P2.0b)** (`RP`, notes `p2-dnse-stream.md`)
- Chạy lại spike live: `side`, độ trễ `ts`, `VOLUME_UNIT`, đơn vị chỉ số, bảng pha phiên (kể cả HNX/UPCoM 14:45), mất kết nối giữa phiên, độ tươi của `rest_poll`; sau đó thêm mục ATC vào notes.
- Chạy `seed-reference --date <ngày>` trước 09:07 (hoặc lịch Dagster 06:00).

**P8 (triển khai & observability)** (`AW`, `RP`, `GP`)
- Telemetry đo độ trễ nguồn → trình duyệt p95 ≤ 1,5 s trên Prometheus/Grafana (architecture §5.7.5).
- Đặt `TRUST_PROXY` = địa chỉ Caddy ở production (biến đã có; khoá đăng nhập và giới hạn WS dùng chung resolver), rate limit `/register` và `/forgot-password`, cookie `Secure`/biến môi trường production, lịch `purgeDeletedUsers` hằng ngày, nhà cung cấp email thật, Google OIDC.
- Ingestor/seed chạy giờ cố định, quota DNSE theo process, `XAUTOCLAIM` cho consumer chết, adapter SSI trên VPS IP cố định, tải bronze lên R2, structlog, resolve lại `VN30F1M` hằng ngày.
