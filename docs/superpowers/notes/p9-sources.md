# P9 spike — nguồn dữ liệu cổ phiếu quốc tế (P9.0)

> **Ngày:** 2026-11-23 (làm sớm trong S1). **Spec:** design P9 §7, technical-design §9 #5.
> **Nhãn:** [V] đọc trên trang/PDF của chính nhà cung cấp · [live] gọi thử hôm nay · [3P] nguồn thứ ba, chưa xác nhận.

## Quyết định (2026-11-23, chủ dự án)

Không nguồn free nào cho phép hiển thị cho người dùng khác. Chủ dự án **chấp nhận rủi ro điều khoản**, chỉ public web ở giai đoạn cuối (ADR-24):

| Vai trò | Nguồn |
|---|---|
| Nguồn chính, cả 3 thị trường | **Yahoo Finance** (`yfinance`) |
| Đối chiếu + dự phòng Mỹ | **Massive (Polygon)** grouped daily — 1 lời gọi/ngày cho toàn bộ cổ phiếu Mỹ |
| Đối chiếu châu Âu | **Alpha Vantage** — 25 lời gọi/ngày: mã có lệnh chờ + ~20 mã xoay vòng |
| Nhật | Chỉ Yahoo; dựa vào quality check + ngưỡng an toàn (BR-123) |
| Giá chỉ-để-xem Mỹ | Alpaca IEX (ADR-23) |
| Không làm | Crawl TradingView; lách cơ chế chống bot (Stooq) |

### `yfinance` 1.8.0 [live, 2026-11-23]

| Mã | Tiền tệ (Yahoo) | Múi giờ | Từ ngày | Số phiên | Cổ tức / split | Nến 20/11/2026 (O/H/L/C, KL) |
|---|---|---|---|---|---|---|
| AAPL | USD | America/New_York | 1980-12-12 | 11.579 | 93 / 5 | 352,87 / 354,34 / 340,56 / 342,56, 80.464.200 |
| SAP.DE | EUR | Europe/Berlin | 1998-04-09 | 7.324 | 28 / 1 | 184,26 / 185,94 / 181,64 / 183,68, 3.536.426 |
| VOD.L | **GBp** (pence) | Europe/London | 1988-10-25 | 9.762 | 69 / 4 | 109,60 / 109,85 / 108,00 / 108,35, 46.918.133 |
| 7203.T | JPY | Asia/Tokyo | 1999-05-06 | 6.879 | 55 / 1 | 3.348 / 3.384 / 3.298 / 3.312, 26.980.700 |

- Nến AAPL 20/11 **khớp từng số** với Twelve Data (key demo) → đối chiếu chéo khả thi.
- Giá trả về là float có nhiễu (`352.910004`) → làm tròn về `price_scale` qua `Decimal` (như `to_int_price` của P0) trước khi lưu.
- Luôn gọi `auto_adjust=False` để lấy **giá gốc** cho khớp lệnh; giá điều chỉnh chỉ cho biểu đồ.
- Mã tiền `GBp` của Yahoo → lưu `currency = 'GBX'`.

### Massive (Polygon) Basic [3P + tài liệu Massive]

- Endpoint grouped daily `/v2/aggs/grouped/locale/us/market/stocks/{date}`: OHLCV + VWAP toàn bộ cổ phiếu Mỹ trong 1 lời gọi.
- Free: 5 lời gọi/phút, chỉ dữ liệu cuối ngày, ~2 năm lịch sử [3P]; **ngày hiện tại trả 403 tới sau nửa đêm ET** [Massive KB] → job đối chiếu Mỹ chạy sau ~12:00 VN hôm sau.
- Flat files không có ở gói free. `api.polygon.io` và `api.massive.com` dùng chung key.

## Spike ban đầu — theo quy tắc cũ (đã thay bằng quyết định trên)

**Theo quy tắc đã chốt** ("không có nguồn free cho phép hiển thị → hoãn thị trường đó"):

| Thị trường | Kết luận | Lý do |
|---|---|---|
| **Mỹ** | **Có điều kiện** | Chỉ Alpaca khả thi, nhưng điều khoản yêu cầu báo trước 30 ngày bằng văn bản và **được Alpaca đồng ý bằng văn bản** trước khi hiển thị cho người dùng khác; ghi "dành cho cư dân Mỹ". |
| **Châu Âu** | **Hoãn** | Không nguồn free nào cho hiển thị. Hợp pháp chỉ có gói trả phí (Twelve Data Pro / add-on Cboe Europe từ 250–300 USD/năm, EODHD thương mại), vẫn cần thêm quyền hiển thị. |
| **Nhật** | **Hoãn** | J-Quants (chính thức JPX) free trễ ~12 tuần và cấm hiển thị cho bên thứ ba; các nguồn khác chỉ dùng cá nhân hoặc không phủ Tokyo. |
| **Tỷ giá** | **OK** | ECB cho phép hiển thị, phải ghi nguồn "ECB". |
| **Lịch giao dịch** | **OK** | `exchange_calendars` phủ đủ sàn. |

**Cập nhật cùng ngày — Alpha Vantage:** giống Alpaca, cần **thỏa thuận bằng văn bản**; khác ở chỗ Alpha Vantage có sẵn chương trình miễn phí không giới hạn cho dự án giáo dục → là ứng viên tốt nhất cho **châu Âu** (có LON, DEX) nếu xin được văn bản cho phép hiển thị cho người dùng. Tokyo chưa xác nhận.

**Lưu ý nhất quán:** nguồn VN đang dùng (DNSE, SSI) cũng có điều khoản "chỉ dùng cá nhân / không phân phối lại"; architecture §5.1 chấp nhận vì là đồ án phi thương mại. Áp cùng chuẩn đó hay chuẩn nghiêm cho P9 là quyết định của chủ dự án (chưa chốt).

## Chi tiết từng nguồn

| Nguồn | Phủ (EOD) | Hạn mức free | Hiển thị cho người dùng khác | URL |
|---|---|---|---|---|
| Alpaca (Basic/Free) | US; lịch sử SIP từ 2016 nếu thời điểm kết thúc cũ hơn 15 phút; live chỉ IEX | 200 lời gọi/phút; WS 30 mã [V] | **Cần báo trước 30 ngày + đồng ý bằng văn bản**; "intended for United States residents only" [V] | alpaca.markets/data · files.alpaca.markets/disclosures/library/TermsAndConditions.pdf |
| Twelve Data (Basic) | US, forex, crypto; EU/JP không (chỉ symbol thử) [V]; key demo: AAPL OK, `SAP@XETR` 401 [live] | 8 credit/phút, 800/ngày [V] | **Không** — "Internal non-display usage" [V] | twelvedata.com/pricing · /terms |
| Finnhub (free) | Không có endpoint nến, kể cả US [V-staff, GitHub #546] | — | **Không** — chỉ dùng cá nhân [V] | finnhub.io/terms-of-service |
| Tiingo (Starter) | US, TQ; không EU/JP [V] | 50/giờ, 1.000/ngày, **500 mã/tháng** [V] | **Không** — "may not display or share the data" [V] | tiingo.com/about/pricing |
| Stooq | Trước đây có US/DE/UK/FR/JP | **Chặn truy cập tự động** bằng JS proof-of-work [live]; từ ~3/2026 cần key qua CAPTCHA [3P] | Không đọc được điều khoản (bị chặn) | stooq.com |
| EODHD (free) | Mọi sàn ở gói trả phí; free 20 lời gọi/ngày [3P] | Quá nhỏ | **Không** — cấm hiển thị trên web/app [3P] | eodhd.com/help/personal-use |
| Marketstack (free) | Không rõ ngoài US | 100 lời gọi/tháng [V] | Không rõ; quá nhỏ | marketstack.com/pricing |
| Alpha Vantage (free) | US + quốc tế theo hậu tố (ví dụ `TSCO.LON`, `MBG.DEX`, `RELIANCE.BSE`); **Tokyo không thấy trong tài liệu** [V] | 25 lời gọi/ngày; `TIME_SERIES_DAILY` free chỉ `compact` (100 phiên gần nhất), `full` và `DAILY_ADJUSTED` là premium [V]; **không giới hạn cho dự án giáo dục/mã nguồn mở đã xác minh** [V, /support] | **Không, trừ khi có thỏa thuận bằng văn bản** — license "for personal, non-commercial use, unless you and Alpha Vantage have agreed otherwise in writing"; "commercial use" gồm mọi mục đích "beyond investment analysis, research, testing, monitoring, and any other activities that are private and individual in nature" (§2.a.i) → web app phục vụ người khác thuộc diện này dù miễn phí. Không có điều khoản riêng về license sàn. [V, ToS PDF] | alphavantage.co/terms_of_service · /support · /documentation |
| Yahoo Finance | — | — | **Cấm** phân phối, cấm thu thập tự động [V] | legal.yahoo.com (§2) |
| J-Quants (Free) | TSE, trễ ~12 tuần [V] | API | **Cấm** cung cấp cho bên thứ ba kể cả phi lợi nhuận [3P, FAQ] | jpx-jquants.com |
| ECB | USD, JPY, GBP, CHF, SEK, DKK, NOK… [live: 2026-11-20 USD 1.0990, JPY 174.35, GBP 0.83735, CHF 0.9223] | Công bố ~16:00 CET (≈ 22:00 VN) ngày làm việc | **Có**, phải ghi nguồn ECB; ECB khuyến cáo chỉ dùng tham khảo, không cho giao dịch thật [V] | ecb.europa.eu |

## `exchange_calendars` 4.13.3 [live]

| Sàn | Phiên 2026 | Giờ (giờ VN, 20/11/2026) |
|---|---|---|
| XNYS, XNAS | 251 | 21:30–04:00 |
| XETR | 254 | 15:00–23:30 |
| XLON | 253 | 15:00–23:30 |
| XPAR, XAMS, XMAD | 256 | 15:00–23:30 |
| XSWX | 251 | 15:00–23:30 |
| XMIL | 254 | 15:00–23:30 |
| XTKS | 242 | 07:00–13:30, nghỉ trưa 09:30–10:30 |

- Lịch mặc định chỉ tới **1 năm sau hôm nay** → job dựng lịch phải chạy lại định kỳ (vd. hằng tháng).
- Một số sàn không có phiên 31/12 → truy vấn khoảng ngày phải kết thúc ở phiên cuối cùng, không phải 31/12.

## `price_scale` (kiến thức sàn, chưa đối chiếu dữ liệu nguồn)

- Mỹ, châu Âu (EUR, CHF): 2.
- Nhật (JPY): **1** — mã TOPIX100 có bước giá 0,1 yên ở vùng giá thấp.
- LSE niêm yết bằng **pence (GBX)** có lẻ → lưu `currency = 'GBX'`, `price_scale` 2; quy đổi = giá / 100 × tỷ giá GBP.

## Chưa kiểm

Trường cổ tức/split của Alpaca; trang giá Finnhub (cần JS); điều khoản Stooq; văn bản license Marketstack; trang EODHD (từ chối kết nối); bài "non-profit subscription" của Twelve Data (support.twelvedata.com/en/articles/11116616).
