# SRS GemTrade: hiện trạng theo module

Mô tả GemTrade **như đang chạy** ở `HEAD`, chia theo module, không lưu lịch sử. Mọi tên, số, route, khoá Valkey và ngưỡng đã được đối chiếu với code; đường dẫn nằm trong từng mục. Khi code và tài liệu khác nhau, **code thắng**: sửa tài liệu, không sửa ngược.

| # | Tài liệu | Nội dung |
|---|---|---|
| 01 | [Tổng quan](01-overview.md) | Tiến trình, profile Compose, luồng dữ liệu, biến môi trường |
| 02 | [Mặt phẳng dữ liệu](02-data-plane.md) | Adapter DNSE/SSI, job batch, CLI, Dagster, bronze, chỉ báo |
| 03 | [Realtime](03-realtime.md) | Ingestor, failover, processor, archiver, khoá Valkey, `md` CLI |
| 04 | [API và hợp đồng](04-api-and-contracts.md) | Route HTTP, mã lỗi problem+json, cookie/CSRF, giao thức WS, contracts, bảng DB |
| 05 | [Tài khoản và watchlist](05-accounts-watchlists.md) | Luồng auth, luật watchlist, mỗi luật gắn BR và file thi hành |
| 06 | [Web](06-web.md) | Route, lấy dữ liệu, kho realtime, bảng giá, biểu đồ, test |
| 07 | [Giao dịch cơ sở](07-trading.md) | Quy tắc thị trường, sổ cái kép, vòng đời lệnh, khớp lệnh 1m, thanh toán T+2, job EOD, cổ tức, CW, reset |
| 08 | [Giao dịch phái sinh](08-derivatives.md) | Tài khoản 500 triệu, ký quỹ ban đầu 17%, lệnh LO/MKT HĐTL VN30, alias `VN30F1M`, lãi/lỗ thực hiện |

## Phạm vi

- Chỉ mô tả **cái đã có trong code**. Cái chưa làm (giám sát ký quỹ 80%/90%, MTM cuối ngày HĐTL, cảnh báo, screener, backtest, thi đấu) không xuất hiện ở đây; xem [`../traceability.md`](../traceability.md).
- Thị trường Mỹ (S15, F-31: P9.0, P9.1) nằm trong các file 02 (`ingest-us`, `sync-us-daily`, NAV quốc tế, lịch Dagster `us_daily_sync`), 03 (khoá `fresh:*`, `market:us:*`, `sys:state:us`, luồng `md:bars:15m`), 04 (tài khoản `international`, ví, đổi tiền, mã lỗi), 06 (web) và 07 (khớp lệnh từ nến 1m/15m, hết hạn, T+1, sự kiện Mỹ). Chưa có XETRA/LSE/Paris/TSE (P9.2) và thi đấu theo thị trường (P9.3).
- Đường dẫn tính từ gốc repo. Định danh (tên hàm, khoá, mã lỗi) giữ nguyên tiếng Anh.

## Quy tắc cập nhật

**Đụng module nào thì cập nhật file srs của module đó trong cùng PR.** Cụ thể:

1. Đổi route, schema, khoá Valkey, ngưỡng, biến môi trường, bảng hoặc luồng: sửa file srs tương ứng cho khớp code, không thêm câu "trước đây là...".
2. Thêm hoặc đổi luật nghiệp vụ: ghi BR id và file thi hành vào bảng của file srs, đồng thời cập nhật [`../traceability.md`](../traceability.md).
3. Trước khi push, skill `archive-before-push` kiểm bước này (cùng archive và traceability).
4. Phát hiện srs sai so với code: sửa srs trước, rồi mới tiếp tục việc đang làm.

## Quan hệ với các lớp khác

| Lớp | Vai trò | Quan hệ với srs |
|---|---|---|
| [`../superpowers/archive/`](../superpowers/archive/README.md) | Nhật ký **theo đợt giao**: quyết định đã chốt, lệch so với kế hoạch, bẫy, số đo | srs là trạng thái hiện tại theo module; archive giải thích *vì sao* và lịch sử |
| [`../business-spec.md`](../business-spec.md) | Đích đến: `F-xx`, `BR-xx` | srs ghi BR nào đang được thi hành ở đâu |
| [`../architecture.md`](../architecture.md) | Đích đến: kiến trúc, SLO, ADR | srs ghi cái thực sự chạy; khác biệt là khoảng cách tới đích |
| [`../technical-design.md`](../technical-design.md) | Đích đến: `TD-xx`, thiết kế chức năng | như trên |
| [`../traceability.md`](../traceability.md) | Ma trận F/BR → trạng thái → test | cột SRS trỏ về file ở đây |

Chạy dự án, lệnh kiểm tra: [`../../README.md`](../../README.md) và [`../../CLAUDE.md`](../../CLAUDE.md).
