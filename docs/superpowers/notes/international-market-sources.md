# Nguồn dữ liệu thị trường quốc tế (đầu vào cho F-31)

Ngày: 2026-12-06
Phạm vi: chọn nguồn giá và danh sách mã cho giao dịch giả lập quốc tế (F-31, `docs/business-spec.md` §18) và nguồn tin quốc tế (F-29, luật BR-160…BR-166 trong `docs/business-spec.md` §17.10).
Phương pháp: chỉ tra cứu web (trang chính thức và blog bên thứ ba). **Chưa gọi thử API nào.** Mọi giới hạn đều ⚠ cho tới spike đầu F-31.

## Kết quả đã kiểm chứng từ spike P9 cũ (2026-11-23)

Chuyển từ nhánh `docs/p9-international` (đã đóng 2026-12-06, lịch sử giữ ở tag `archive/p9-international-2026-11-23`). Nhãn: [V] đọc trên trang hoặc PDF của chính nhà cung cấp · [live] gọi thử ngày 23/11 · [3P] nguồn thứ ba. Những dòng này **thay** cho số liệu tra blog ở bảng "Đánh giá nguồn" bên dưới khi hai bên khác nhau.

**Điều khoản hiển thị cho người dùng khác (spike §18.12 mục 1):**

| Nguồn | Kết luận |
|---|---|
| Yahoo Finance | **Cấm** phân phối lại và thu thập tự động [V, legal.yahoo.com §2]. Ngày 23/11 chủ dự án đã chấp nhận rủi ro này, chỉ public ở giai đoạn cuối (ADR-24 của thiết kế cũ) |
| Alpaca | Cần **báo trước 30 ngày và được đồng ý bằng văn bản** trước khi hiển thị cho người khác; dữ liệu "dành cho cư dân Mỹ" [V, TermsAndConditions.pdf] |
| Alpha Vantage | Chỉ dùng cá nhân trừ khi có thỏa thuận bằng văn bản; có chương trình miễn phí cho dự án giáo dục [V] |
| Twelve Data, Tiingo, Finnhub, EODHD | Không cho hiển thị [V/3P] |
| J-Quants | Cấm cung cấp cho bên thứ ba, kể cả phi lợi nhuận [3P, FAQ] |
| **ECB (tỷ giá)** | **Cho phép hiển thị**, phải ghi nguồn "ECB"; công bố khoảng 16:00 CET ngày làm việc, chỉ để tham khảo [V] |

**Dữ liệu và kỹ thuật:**
- `yfinance` 1.8.0 [live]: có lịch sử, cổ tức, chia tách cho `AAPL`, `SAP.DE`, `VOD.L`, `7203.T`; nến AAPL khớp từng số với Twelve Data. Giá là float có nhiễu → làm tròn qua `Decimal` về `price_scale`. Luôn gọi `auto_adjust=False` để lấy giá gốc cho khớp lệnh.
- LSE: Yahoo trả tiền tệ `GBp` (pence) → lưu `currency = 'GBX'`, `price_scale` 2, quy đổi = giá / 100.
- `price_scale`: Mỹ, EUR = 2; JPY = **1** (mã TOPIX100 có bước 0,1 yên).
- **Finnhub free không có endpoint nến**, kể cả Mỹ [V]. **Stooq chặn truy cập tự động** (JS proof-of-work, từ ~3/2026 cần key qua CAPTCHA) [live/3P] → loại cả hai khỏi vai trò dự phòng.
- Massive (Polygon) free: endpoint grouped daily cho toàn bộ cổ phiếu Mỹ trong 1 lời gọi; ngày hiện tại trả 403 tới sau nửa đêm ET [3P + KB] → hợp làm nguồn đối chiếu Mỹ chạy hôm sau.
- `exchange_calendars` 4.13.3 [live]: phủ XNYS, XNAS, XETR, XLON, XPAR, XTKS; chỉ sinh lịch tới 1 năm sau hôm nay → job dựng lịch chạy lại hằng tháng; một số sàn không có phiên 31/12.

**Hệ quả cho F-31 (chờ người dùng chốt):** theo lựa chọn (a) ở `business-spec.md` §18.11, việc Yahoo cấm phân phối lại nghĩa là F-31 chỉ làm Mỹ, trừ khi người dùng giữ lại quyết định chấp nhận rủi ro như ngày 23/11. Phần Mỹ cũng cần văn bản đồng ý của Alpaca. Tỷ giá ECB hợp lệ nhưng chỉ có một lần mỗi ngày, nên BR-189 (đổi tiền ở lần cập nhật tỷ giá kế tiếp) sẽ chờ tới ngày làm việc sau nếu dùng ECB.

## Quyết định của người dùng (2026-12-06)

1. Thêm **giao dịch giả lập quốc tế**, không chỉ xem giá. Việc này mở rộng D3 (§0 `business-spec.md`) và cần ghi thành quyết định khi duyệt F-31.
2. **Mỹ:** realtime.
3. **Châu Âu và Nhật:** chấp nhận giá **trễ khoảng 15–20 phút**, vì không có nguồn realtime miễn phí.

## Đề xuất cơ chế (chờ spec F-31)

- Châu Âu và Nhật: lấy giá từ Yahoo mỗi 15 phút (chu kỳ đặt trong cấu hình) cho danh sách mã theo **rổ chỉ số** (Nikkei 225, DAX 40, FTSE 100, CAC 40, khoảng 400 mã). Ước tính 22 lần/ngày cho Tokyo, khoảng 34 lần/ngày cho XETRA và LSE, tổng khoảng 250–300 request/ngày ⚠.
- Lệnh chỉ khớp với **nến 15 phút có thời điểm sau lúc đặt lệnh**, để người dùng không biết trước kết quả. Giao diện luôn ghi rõ giá trễ và thời điểm của giá.
- Dự phòng: khi Yahoo lỗi thì hạ xuống khớp theo **nến ngày** (Stooq hoặc Marketstack), ghi event chuyển mức và báo người dùng, giống failover DNSE → SSI.
- Nhật: nến chạm trần thì không khớp lệnh mua, nến chạm sàn thì không khớp lệnh bán. Giao dịch theo lô 100 cổ phiếu. Thanh toán T+2 cho cả châu Âu và Nhật ⚠.
- Mỹ: khối lượng của IEX thấp hơn thực tế, nên luật giới hạn khớp theo % khối lượng (cùng tinh thần D2) phải dùng khối lượng đầy đủ cuối ngày từ Yahoo.

## Đánh giá nguồn

| Nguồn | Thị trường | Gói miễn phí | Realtime | Giấy phép | Kết luận |
|---|---|---|---|---|---|
| Alpaca | Mỹ | WebSocket, khoảng 200 req/phút | Có, chỉ IEX | ⚠ cần kiểm điều khoản hiển thị lại | **Nguồn chính Mỹ** |
| Finnhub | Mỹ, có tin theo mã | WebSocket 50 mã, 60 req/phút; **không có nến** [V, spike 23/11] | Có; REST có thể trễ 15 phút | Chỉ dùng cá nhân [V] | Không dùng làm nguồn giá; chỉ còn là ứng viên tin tức (cách B của F-29) |
| Twelve Data | Mỹ + quốc tế | 800 credit/ngày, 8/phút | WebSocket chủ yếu trả phí | ⚠ | Loại vì hạn mức thấp |
| NASDAQ Trader (`nasdaqlisted.txt`, `otherlisted.txt`) | Mỹ (danh sách mã) | Miễn phí | — | File công khai | **Nguồn danh sách mã Mỹ** |
| Yahoo (`yfinance`) | Toàn cầu | Không có hạn mức công bố | Trễ khoảng 15–20 phút, nến 1 phút (7 ngày) và 5 phút (60 ngày) | ⚠ không có API chính thức, hay bị chặn 429 | **Nguồn chính châu Âu và Nhật** |
| Stooq | Mỹ, Đức, Anh, Nhật… | CSV cuối ngày | Không | ⚠ | **Loại**: chặn truy cập tự động [live, spike 23/11] |
| Marketstack | Hơn 2.700 sàn (theo quảng cáo, chưa xác nhận Tokyo/XETRA/LSE) | 100 req/tháng, cuối ngày, lịch sử 1 năm | Không (intraday từ $9.99/tháng) | Phi thương mại, rõ ràng | Đối chiếu châu Âu; gói Basic là lựa chọn nâng cấp rẻ nhất |
| Alpha Vantage | Mỹ + ngoài Mỹ (độ phủ mỏng) | 25 req/ngày, 5/phút | Không | ⚠ | Loại |
| Polygon / Massive | Chỉ Mỹ (thêm forex, crypto) | Hạn chế | Trả phí | Rõ ràng | Loại vì không có châu Âu và Nhật |
| J-Quants (JPX) | Nhật | Trễ 12 tuần, lịch sử khoảng 2 năm, mỗi lần đăng ký dùng 1 năm | Không | ⚠ dành cho cá nhân, có thể cấm phân phối lại | Đối chiếu chất lượng lịch sử Nhật |
| Infoway | Mỹ, Trung Quốc, Hồng Kông, Nhật, Hàn, Ấn, Đài; không có châu Âu | WebSocket 1 kết nối, 10 mã | Có | ⚠ chưa rõ giấy phép JPX; chỉ có tài liệu do chính họ viết | Tùy chọn: demo khoảng 10 mã Nhật realtime |
| Binance | Crypto | WebSocket công khai | Có | Rõ ràng | Adapter đã có; chỉ dùng nếu sau này thêm crypto |

## Việc cho spike đầu F-31

1. Đọc điều khoản hiển thị lại giá cho nhiều người dùng của Alpaca, Finnhub và Yahoo. Đây là rủi ro lớn nhất.
2. Đo tần suất Yahoo chịu được với khoảng 400 mã mỗi 15 phút, và xác nhận độ trễ thực tế của châu Âu và Tokyo.
3. Gọi thử Marketstack với key miễn phí: xác nhận có XETRA, LSE, TSE và số mã tối đa trong một request.
4. Kiểm tra Stooq có nến ngày cho các rổ chỉ số không.

## Nguồn tham khảo

- https://polygon.io/knowledge-base/article/does-polygon-offer-international-data
- https://marketstack.com/pricing
- https://jpx-jquants.com/en/help/plan
- https://www.jpx.co.jp/english/corporate/news/news-releases/6020/20230403-01.html
- https://docs.infoway.io/en-docs/getting-started/api-limitation/websocket-limitation
- https://blog.infoway.io/en/get-japan-stock-data-via-api-real-time-historical/
- https://www.nasdaqtrader.com/trader.aspx?id=symboldirdefs
- https://dev.to/kevin_menesesgonzlez/free-stock-market-api-7-real-options-in-2026-tested-48b7
