# S14 spike: nguồn khối ngoại (F-23) và phân tích cơ bản mở rộng (F-25)

> **Ngày:** 2026-12-12 (thứ Bảy, thị trường nghỉ). **Spec:** business-spec §17.4 (BR-125…127), §17.6 (BR-130, BR-131).
> **Nhãn:** [live] gọi thử hôm nay · [sdk] đọc mã nguồn SDK chính thức `dnse-sdk-openapi` 2.4.2 (PyPI) · [chưa kiểm] chưa xác nhận.

## Kết luận

- **F-23: đạt (BR-125).** DNSE trả số liệu khối ngoại theo mã qua REST và WebSocket. Time & sales đã có cờ chủ động mua/bán của nguồn (`side`), nên BR-126 dùng cờ nguồn, không phải ước lượng.
- **F-25: đạt (BR-130).** BCTC nhiều kỳ và ngành đã có từ P6 (Vietcap, ADR-25). Cổ đông lớn có ở Vietcap `/shareholder`. Lịch sử cổ tức lấy từ `corporate_actions` (DNSE, đã đồng bộ cho xử lý quyền).

## DNSE khối ngoại

### REST `GET /price/{symbol}/foreign-trading` [live + sdk]

- Tham số: `boardId` (`G1`), `from`, `to` (**epoch giây**, bắt buộc; chuỗi ngày bị từ chối `invalid format of timestamp param`), `limit`, `order` (`ASC`/`DESC`), `nextPageToken`.
- **Khoảng `from`–`to` tối đa ~24 giờ**: 00:00–23:59:59 UTC một ngày được; 2 ngày trở lên trả `400 range exceeds maximum time range`. Lấy lịch sử = một lời gọi mỗi (mã, ngày).
- Trả `{"foreigners": [...], "nextPageToken": "..."}`. Mỗi dòng là **một ảnh chụp lũy kế trong ngày**, nhiều hơn 500 dòng/ngày với FPT. Số cuối ngày = dòng đầu với `order=DESC&limit=1`.
- Trường (số dạng chuỗi): `marketId`, `boardId`, `symbol`, `tradingSessionId`, `buyVolume`, `buyTradedAmount`, `sellVolume`, `sellTradedAmount`, `totalBuyVolume`, `totalBuyTradedAmount`, `totalSellVolume`, `totalSellTradedAmount`, `foreignerOrderLimitQuantity` (room còn được đặt), `foreignerBuyPossibleQuantity`, `time` (giờ VN, `yyyy-MM-dd HH:mm:ss.SSS`).
- `buy*`/`sell*` nhỏ hơn hoặc bằng `totalBuy*`/`totalSell*` (FPT 2026-12-11: mua 3.296.300 so với tổng 3.796.812). Giả thuyết: `buy*` là khớp lệnh lô chẵn, `total*` gồm cả thỏa thuận [chưa kiểm]. GemTrade hiển thị `total*` làm số chính và ghi rõ trong srs.
- Giá trị là **VND** (FPT bán 72.606.250.000), không phải nghìn đồng như giá.
- Phủ: HOSE (FPT), HNX (SHS), UPCoM (ACV) đều có 2026-12-11.
- **Lịch sử từ khoảng tháng 4–5/2026**: 2026-05-04 có dữ liệu, 2026-04-01 trở về trước rỗng (`foreigners: []`).
- Hạn mức REST `/price/*`: chưa thấy header; giả định chung 1.000 lời gọi/giờ như `/market/instruments` [chưa kiểm]. Job đêm ~1.550 mã × 1 lời gọi ≈ 1,5 giờ.

### WebSocket `foreign.{board}` [sdk]

- Channel `foreign.G1.msgpack`, cùng trường như REST cộng `transactTime`, `foreignInvestorTypeCode`. Chưa nhận tin thật (thị trường nghỉ) [chưa kiểm]. Mỗi (channel, mã) tính vào giới hạn 200 stream/kết nối (p2-dnse-stream.md).

### Time & sales [live]

- `GET /price/{symbol}/trades/latest` trả `trades[]` có `side` (`BUY`/`SELL`/`UNSPECIFIED`), `matchPrice`, `matchQtty`, `time`. Stream `tick_extra.G1` có cùng trường và đã được pipeline realtime dùng làm `Tick`.

## Vietcap cổ đông lớn [live]

- `GET https://trading.vietcap.com.vn/api/iq-insight-service/v1/company/{symbol}/shareholder` → `data[]` (FPT: 67 dòng): `ownerName`, `ownerNameEn`, `ownerCode`, `positionName`, `positionNameEn`, `quantity`, `percentage` (tỷ lệ 0–1), `ownerType` (`INDIVIDUAL`, …), `updateDate`, `publicDate`.
- 404 với: `/shareholders`, `/major-shareholder`, `/dividend(s)`, `/events?eventCode=DIV`, `/news`, `/sub-company`, `/officers`.
- Cùng `Crawl-delay: 10` như các đường dẫn BCTC (p6-financials-sources.md).

## Dữ liệu F-25 đã có

- `financial_statements` (năm và quý, `public_date`), `financial_items`, `company_profiles.industry` (từ `sectorVn`), `financial_fetch_state`: migration `20270308000001_financial_statements.sql`.
- Chỉ `apps/api/src/market/overview.ts` đọc các bảng này; chưa có route hay trang nào cho F-25.
