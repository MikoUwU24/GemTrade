# P6 spike: nguồn báo cáo tài chính (P6.1, F-14)

> **Ngày:** 2026-12-05. **Spec:** business-spec §9 (BR-80…85), technical-design §4.7, architecture §5.1 ("BCTC, sự kiện DN: xác định ở P1 (SSI/DNSE/CafeF)").
> **Nhãn:** [docs] đọc tài liệu chính thức · [live] gọi thử hôm nay · [chưa kiểm] chưa xác nhận.

## Kết luận

Hai nguồn chính thức đang dùng (DNSE, SSI) **không có BCTC hay chỉ số tài chính**. Nguồn duy nhất trả được đủ dữ liệu là **API công khai không chính thức của Vietcap**, có cùng loại rủi ro điều khoản như Yahoo ở P9 (ADR-24). Chọn nguồn là quyết định của chủ dự án (mục "Cần chốt").

## DNSE LightSpeed [docs + live]

- Mục market data chỉ có: OHLC, secdef (trần/sàn/tham chiếu), `GET /market/instruments`, khớp lệnh, bid/ask, **NĐT nước ngoài**, phiên, giá dự khớp, chỉ số, sự kiện quyền, giá đóng cửa, ngày làm việc. Không có BCTC, chỉ số tài chính hay ngành [docs, developers.dnse.com.vn].
- `GET /market/instruments?symbol=FPT` trả `{data, total, page, pageSize}`; mỗi dòng chỉ có `symbol, marketId, securityGroupId, symbolType, listedDate, shortName, name, indexName` → **không có số cổ phiếu lưu hành, không có ngành** [live].
- Hạn mức: `/market/instruments` 1.000/giờ, 10.000/ngày [docs].
- Phụ: endpoint "Dữ liệu NĐT nước ngoài" có thể dùng cho F-23 (khối ngoại) [chưa kiểm].

## SSI FastConnect Data [docs]

- Endpoint: `Securities`, `SecuritiesDetails`, `IndexComponents`, `IndexList`, `DailyOhlc`, `IntradayOhlc`, `DailyIndex`, `DailyStockPrice`. Không có BCTC, chỉ số hay ngành.
- `SecuritiesDetails.ListedShare` (chuỗi) = **số cổ phiếu niêm yết** → dùng được để đối chiếu số cổ phiếu.

## Vietcap `trading.vietcap.com.vn/api/iq-insight-service/v1/company/{symbol}` [live, không xác thực]

| Đường dẫn | Nội dung |
|---|---|
| `/financial-statement?section=INCOME_STATEMENT\|BALANCE_SHEET\|CASH_FLOW` | `{years, quarters}`. FPT: 8 năm (2018–2025), 35 quý (Q1/2018 → **Q3/2026**, công bố 2026-10-29). Trường mã hoá `isa1…`, `bsa1…`; số tiền là VND (float) |
| `/financial-statement/metrics` | Từ điển chỉ tiêu: `field`, `titleVi`, `titleEn`, `level`, `parent`. Bảng cân đối 122, KQKD 25, LCTT 41, thuyết minh 157 dòng |
| `/statistics-financial` | Chỉ số TTM theo quý: `pe, pb, ps, roe, roa, marketCap, numberOfSharesMktCap, debtToEquity, currentRatio, grossMargin, evToEbitda…` (40 kỳ, mới nhất Q3/2026) |
| `/` (gốc) | Hồ sơ công ty: `issueShare`, `numberOfSharesMktCap`, tên Việt/Anh, khuyến nghị của Vietcap… Trường ngành **chưa xem hết** (lệnh gọi bị chặn giữa chừng) |

- **Cấu trúc theo loại DN (BR-82) có sẵn:** tiền tố `bsa` chung, `bsb` ngân hàng, `bsi` bảo hiểm, `bss` chứng khoán. VCB: 45 trường `bsb` khác 0; FPT gần như chỉ `bsa` → suy ra `company_type` từ tiền tố được.
- Phủ thử: FPT, VCB (ngân hàng), SSI (chứng khoán), BVH (bảo hiểm), SHS (HNX), ACV (UPCoM): đều có Q3/2026.
- `robots.txt`: `Allow: /`, **`Crawl-delay: 10`**. Không thấy header rate limit. Điều khoản sử dụng API: chưa đọc.
- Ước lượng: ~1.540 mã × 4 lời gọi × 10 s ≈ **17 giờ cho lần nạp đầu**; sau đó chỉ gọi lại mã có `publicDate` mới (theo mùa BCTC), vừa trong job đêm.

## Đã thử, không dùng được [live]

| Nguồn | Kết quả |
|---|---|
| TCBS `apipubaws.tcbs.com.vn/tcanalysis/...` | 403, chắn bởi Cloudflare challenge. Không lách |
| KBS `kbbuddywts.kbsec.com.vn/...` | 404 (đường dẫn cũ) |

Không thử: CafeF, Vietstock, FireAnt (cần token hoặc trang HTML); FiinPro, Vietstock API (trả phí, trái D1); file PDF công bố thông tin của HOSE/HNX/SSC (chính thức nhưng phải trích xuất từ PDF, quá nặng cho P6).

## Cần chốt (chủ dự án)

1. **Dùng Vietcap làm nguồn BCTC?** Rủi ro: API không chính thức, chưa rõ điều khoản, có thể đổi hoặc bị chặn bất cứ lúc nào (TCBS đã đóng). Nếu chấp nhận, ghi thành ADR như ADR-24.
2. **Tự tính chỉ số hay lấy chỉ số của Vietcap?** Đề xuất: tự tính EPS TTM, BVPS, ROE, P/E, P/B từ BCTC thô và giá của mình (một công thức ở mọi nơi, giống BR-24/BR-90); dùng `statistics-financial` của Vietcap chỉ để đối chiếu.
3. **Không chấp nhận** → F-14 chỉ còn vốn hoá (giá × `ListedShare` của SSI) và lọc kỹ thuật; P/E, ROE… hoãn.

## Thiết kế gợi ý nếu chọn Vietcap

- Adapter riêng sau interface nguồn BCTC, để thay nguồn không đụng dbt.
- Bronze lưu nguyên JSON (`bronze/vietcap/financials/dt=…`), silver `financial_statements` (symbol, kỳ, chỉ tiêu, giá trị), `company_type` suy từ tiền tố.
- Giãn ≥ 10 s mỗi lời gọi theo `Crawl-delay`; chạy được lại, chỉ tải mã có kỳ mới.
- Đối chiếu số cổ phiếu với `SecuritiesDetails.ListedShare` của SSI; lệch quá ngưỡng → cảnh báo, không tự sửa.
