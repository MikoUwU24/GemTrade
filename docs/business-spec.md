# GemTrade — Đặc tả nghiệp vụ & chức năng

> **Trạng thái:** Draft v0.1 · 2026-11-20 · chờ duyệt.
> **Liên quan:** `docs/architecture.md` (kiến trúc), `docs/superpowers/plans/2026-11-20-gemtrade-roadmap.md` (lộ trình — sẽ cập nhật sau khi tài liệu này được duyệt).
> **Quy ước:** `F-xx` = chức năng, `BR-xx` = luật nghiệp vụ, `AC` = tiêu chí chấp nhận. Thông số pháp lý/thị trường đánh dấu **⚠** là cần xác minh lại với quy định hiện hành trước khi code — tất cả đều nằm trong cấu hình, không hard-code.

---

## 0. Các quyết định phạm vi đã chốt

| # | Quyết định | Hệ quả |
|---|---|---|
| D1 | **Đối tượng:** đồ án + người dùng thử. Đăng ký công khai, miễn phí toàn bộ, quy mô vài trăm người dùng. | 2 vai trò `user`/`admin`; không có gói trả phí; giữ trong điều khoản "phi thương mại" của nguồn dữ liệu. |
| D2 | **Giao dịch giả lập:** theo luật VN, khớp theo giá khớp thật của thị trường. | Không mô phỏng sổ lệnh/hàng đợi; giới hạn khớp theo % khối lượng thật. |
| D3 | **Thị trường:** cổ phiếu + ETF (HOSE/HNX/UPCoM) **+ hợp đồng tương lai VN30 + chứng quyền có bảo đảm (CW)**. | Thêm tài khoản phái sinh (ký quỹ, mua/bán khống, lãi lỗ hằng ngày, đáo hạn); CW có đáo hạn và thanh toán tiền. |
| D3b | **Mở rộng (2026-12-06):** thêm cổ phiếu quốc tế (Mỹ, XETRA, LSE, Euronext Paris, TSE), chỉ giao dịch giả lập (F-31, §18). | Tài khoản quốc tế nhiều ví (USD/EUR/GBP/JPY); giá phần lớn trễ ~15–20 phút; nội dung tin quốc tế giữ nguyên ngôn ngữ (BR-162). |
| D4 | **Mở rộng:** backtest, thêm chỉ báo (Bollinger, Stochastic, ATR, Volume MA), kênh Telegram + Web Push, bảng xếp hạng/thi đấu. | Thêm 2 module (Backtest, Competition), mở rộng Notification và Indicator. |

**Ngoài phạm vi (non-goals):** giao dịch tiền thật hoặc kết nối lệnh tới công ty chứng khoán · ký quỹ (margin) cho cổ phiếu · bán khống cổ phiếu · quyền chọn, trái phiếu, quỹ mở · mạng xã hội (theo dõi, kết bạn, nhắn tin); riêng blog cộng đồng có bình luận và lượt thích từ 2026-12-20, §17.11 · AI dự báo/khuyến nghị · ứng dụng mobile native (web responsive là đủ) · đa ngôn ngữ (chỉ tiếng Việt).

---

## 1. Tác nhân

| Tác nhân | Mô tả | Quyền |
|---|---|---|
| **Khách (Guest)** | Chưa đăng nhập | Xem bảng giá, biểu đồ, chỉ số, screener (không lưu), bảng xếp hạng công khai |
| **Người dùng (User)** | Đã đăng ký và xác thực email | Mọi chức năng cá nhân: watchlist, giao dịch giả lập, cảnh báo, bộ lọc đã lưu, dashboard, backtest, tham gia thi đấu |
| **Quản trị (Admin)** | Người vận hành | Quản lý người dùng, theo dõi job và chất lượng dữ liệu, tạo mùa thi đấu, cấu hình luật thị trường, thông báo hệ thống |
| **Hệ thống (Scheduler)** | Tác nhân tự động | Chạy job dữ liệu, khớp lệnh, đáo hạn, thanh toán T+2, tính NAV, đánh giá cảnh báo |
| Bên ngoài | Nguồn dữ liệu (DNSE, SSI, Yahoo), dịch vụ email, Telegram Bot API, trình duyệt (Web Push) | — |

---

## 2. Danh mục chức năng

Ưu tiên theo MoSCoW: **M** (bắt buộc), **S** (nên có), **C** (có thì tốt). Phase theo roadmap (đánh số lại ở §13).

| ID | Chức năng | Ưu tiên | Phase |
|---|---|---|---|
| **F-01** | Tài khoản: đăng ký, xác thực email, đăng nhập, quên mật khẩu, xóa tài khoản | M | P2 |
| **F-02** | Bảng giá realtime theo sàn / nhóm (VN30, ngành) / watchlist | M | P2 |
| **F-03** | Trang chi tiết mã: biểu đồ, thông tin cơ bản, chỉ số tài chính | M | P1 |
| **F-04** | Dữ liệu lịch sử OHLCV đa khung, **giá điều chỉnh** | M | P0–P1 |
| **F-05** | Chỉ báo kỹ thuật: SMA, EMA, RSI, MACD | M | P1 |
| **F-06** | Chỉ báo mở rộng: Bollinger Bands, Stochastic, ATR, Volume MA | S | P1 |
| **F-07** | Watchlist (nhiều danh sách, đồng bộ đa thiết bị) | M | P2 |
| **F-08** | Giao dịch giả lập cổ phiếu/ETF | M | P3 |
| **F-09** | Giao dịch giả lập chứng quyền (CW) | S | P3 |
| **F-10** | Giao dịch giả lập hợp đồng tương lai VN30 | S | P4 |
| **F-11** | Cảnh báo giá và chỉ số kỹ thuật | M | P5 |
| **F-12** | Thông báo: in-app, email | M | P5 |
| **F-13** | Thông báo: Telegram, Web Push | S | P5 |
| **F-14** | Screener theo chỉ số tài chính | M | P6 |
| **F-15** | Screener theo tín hiệu kỹ thuật, bộ lọc đã lưu, báo mã mới vào bộ lọc | M | P6 |
| **F-16** | Dashboard cá nhân hóa, so sánh hiệu suất danh mục với chỉ số | M | P6 |
| **F-17** | Backtest chiến lược theo tín hiệu | S | P7 |
| **F-18** | Bảng xếp hạng và thi đấu theo mùa | C | P7 |
| **F-19** | Quản trị: người dùng, job, chất lượng dữ liệu, mùa thi đấu, cấu hình luật | M | xuyên suốt |
| **F-20** | Công cụ biểu đồ nâng cao: vẽ, lưu cấu hình, loại biểu đồ, so sánh mã | S | P6 |
| **F-21** | Lệnh, vị thế và sự kiện doanh nghiệp hiển thị trên biểu đồ | S | P6 |
| **F-22** | Trang chủ và tổng quan thị trường: độ rộng, top mã, mã ảnh hưởng chỉ số, heatmap | S | P6 |
| **F-23** | Khối ngoại và chi tiết khớp lệnh (time & sales) | C | P7 (sau spike nguồn) |
| **F-24** | Lịch sự kiện (GDKHQ, đáo hạn CW/HĐTL) | C | P5 |
| **F-25** | Phân tích cơ bản mở rộng: BCTC nhiều kỳ, so sánh cùng ngành, hồ sơ DN | C | P7 (sau spike nguồn) |
| **F-26** | Lệnh điều kiện: cắt lỗ, chốt lời, OCO | S | P5 |
| **F-27** | Nhật ký giao dịch, thống kê theo lệnh, xuất CSV | S | P6 |
| **F-28** | Tiện ích giao diện: giao diện tối, phím tắt, tùy chỉnh bảng giá, PWA, hướng dẫn | C | P5 (PWA), P8 (còn lại) |
| **F-29** | Tin tức tài chính tổng hợp (tiêu đề + liên kết), gắn mã | S | P6 |
| **F-30** | Blog: bài viết do admin soạn (hướng dẫn, kiến thức, nhận định học tập, cập nhật sản phẩm) | S | P7 |
| **F-31** | Thị trường quốc tế (Mỹ, XETRA, LSE, Euronext Paris, TSE): bảng giá, giao dịch giả lập nhiều ví, thi đấu theo thị trường | C | P9 |

F-20…F-30 được bổ sung ngày 2026-11-30 sau khi so sánh với TradingView và các trang tài chính trong nước. Chi tiết và các quyết định ở §17. F-31 được bổ sung ngày 2026-12-06, chi tiết ở §18.

---

## 3. F-01 — Tài khoản

**Luồng chính:** đăng ký (email + mật khẩu + tên hiển thị) → email xác thực (link hết hạn sau 24 giờ) → đăng nhập → sử dụng.

| Mã | Luật |
|---|---|
| BR-01 | Email là duy nhất, không phân biệt hoa thường. Mật khẩu ≥ 10 ký tự, không nằm trong danh sách mật khẩu phổ biến. |
| BR-02 | Chưa xác thực email: chỉ có quyền của Khách; không nhận thông báo email. |
| BR-03 | Đăng nhập sai 5 lần/15 phút → khóa tạm 15 phút theo email + IP. |
| BR-04 | Phiên đăng nhập hết hạn sau 30 ngày không hoạt động; người dùng xem và đăng xuất được từng thiết bị. |
| BR-05 | **Xóa tài khoản** xóa toàn bộ dữ liệu cá nhân trong 7 ngày; kết quả thi đấu đã kết thúc được ẩn danh thành "Người dùng đã xóa". |
| BR-06 | Tên hiển thị (nickname) công khai trên bảng xếp hạng, có thể đổi 1 lần/30 ngày; không hiển thị email ở bất kỳ đâu công khai. |
| BR-07 | Người dùng phải đồng ý điều khoản: *sản phẩm là công cụ học tập/giả lập, không phải khuyến nghị đầu tư, không giao dịch tiền thật*. |

**AC:** đăng ký → nhận email trong 1 phút → bấm link → đăng nhập được; link dùng lần 2 báo "đã sử dụng".

---

## 4. F-02, F-03, F-07 — Dữ liệu thị trường & Watchlist

### Bảng giá (F-02)
- Cột: mã, giá trần/sàn/tham chiếu, giá khớp, +/− và %, tổng khối lượng, 3 bước giá mua/bán tốt nhất (nếu nguồn có), cao/thấp trong ngày, khối ngoại (nếu nguồn có).
- Màu chuẩn VN: tím = trần, xanh lam = sàn, vàng = tham chiếu, xanh lá = tăng, đỏ = giảm.
- Bộ lọc nhanh: HOSE, HNX, UPCoM, VN30, phái sinh, chứng quyền, ngành, watchlist.
- Hiển thị trạng thái phiên (ATO, liên tục, nghỉ trưa, ATC, đóng cửa) và độ trễ dữ liệu.
- Ngoài giờ giao dịch: hiển thị giá đóng cửa phiên gần nhất.

### Trang chi tiết mã (F-03)
- Biểu đồ nến + khối lượng; khung 1m, 5m, 15m, 1h, 1D, 1W, 1M.
- Thông tin: tên DN, sàn, ngành, vốn hóa, P/E, P/B, ROE, EPS, số CP lưu hành; với CW: tổ chức phát hành, mã cơ sở, tỷ lệ chuyển đổi, giá thực hiện, ngày đáo hạn, trạng thái ITM/OTM; với hợp đồng tương lai: tháng đáo hạn, ngày giao dịch cuối, basis (chênh lệch với VN30).
- Nút nhanh: thêm vào watchlist, đặt lệnh, tạo cảnh báo.

### Watchlist (F-07)
| Mã | Luật |
|---|---|
| BR-10 | Tối đa 10 watchlist/người, 100 mã/watchlist. |
| BR-11 | Thay đổi đồng bộ tới các thiết bị/tab đang mở trong ≤ 2 giây; khi xung đột, bản ghi mới nhất trên server thắng và client tải lại. |
| BR-12 | Mã bị hủy niêm yết / hợp đồng đáo hạn được tự động đánh dấu "không còn giao dịch", không tự xóa. |

---

## 5. F-04, F-05, F-06 — Lịch sử & chỉ báo kỹ thuật

| Mã | Luật |
|---|---|
| BR-20 | Lịch sử nến ngày từ 2015 (hoặc ngày niêm yết nếu sau); nến 1 phút giữ tối thiểu 1 năm. |
| BR-21 | Biểu đồ và chỉ báo dùng **giá điều chỉnh** (theo nguồn DNSE). Giá gốc được lưu từ 2026-11-23 (`ohlcv_1d_raw`). Khi nguồn điều chỉnh lại lịch sử, hệ thống phát hiện và cập nhật trong đêm. |
| BR-22 | Phái sinh và CW không có giá điều chỉnh. Biểu đồ hợp đồng tương lai có thêm chuỗi liên tục "VN30F1M" (nối hợp đồng gần nhất, chuyển kỳ vào ngày giao dịch cuối cùng). |
| BR-23 | Nến đang hình thành được cập nhật realtime; nến ngày được đối chiếu và chốt sau phiên (≤ 16:00). |

**Chỉ báo và tham số** (người dùng chỉnh được trong khoảng cho phép):

| Chỉ báo | Mặc định | Khoảng cho phép | Ghi chú |
|---|---|---|---|
| SMA | 20, 50, 200 | n ∈ [2, 200] | Tối đa 5 đường cùng lúc |
| EMA | 12, 26 | n ∈ [2, 200] | α = 2/(n+1) |
| RSI | 14 | n ∈ [2, 50] | Làm mượt Wilder; vùng 30/70 |
| MACD | 12, 26, 9 | fast < slow ≤ 100 | Đường MACD, signal, histogram |
| Bollinger Bands | 20, 2 | n ∈ [5, 100], k ∈ [1, 3] | SMA ± k × độ lệch chuẩn tổng thể |
| Stochastic | 14, 3, 3 | %K ∈ [5, 50] | %K làm mượt, %D |
| ATR | 14 | n ∈ [2, 50] | Làm mượt Wilder |
| Volume MA | 20 | n ∈ [2, 100] | |

| Mã | Luật |
|---|---|
| BR-24 | Một chỉ báo cho ra **cùng giá trị** trên biểu đồ, trong screener, cảnh báo và backtest (sai số ≤ 1e-6). |
| BR-25 | Không hiển thị giá trị chỉ báo khi chưa đủ dữ liệu khởi động (warm-up); với EMA/RSI/MACD cần ≥ 3n nến. |

---

## 6. F-08, F-09, F-10 — Giao dịch giả lập

### 6.1 Tài khoản giả lập

| Mã | Luật |
|---|---|
| BR-30 | Mỗi người dùng có **1 tài khoản cơ sở** (cổ phiếu, ETF, CW) với **1.000.000.000 đ** tiền ảo và **1 tài khoản phái sinh** với **500.000.000 đ**. Hai tài khoản độc lập, không chuyển tiền qua lại. |
| BR-31 | Người dùng có thể **reset** tài khoản (về số tiền ban đầu, xóa vị thế) tối đa 1 lần/7 ngày. Reset tạo một "giai đoạn" mới; lịch sử giai đoạn cũ vẫn xem được. Tài khoản thi đấu (§10) không reset được. |
| BR-32 | Mọi thay đổi tiền và chứng khoán được ghi vào sổ cái bất biến; sửa sai bằng bút toán đảo, không sửa đè. |

### 6.2 Luật chung khi đặt lệnh

| Mã | Luật |
|---|---|
| BR-33 | Loại lệnh: **LO** (giới hạn), **MP/MTL** (thị trường — HOSE gọi MP, HNX gọi MTL/MOK/MAK; giả lập gộp thành "lệnh thị trường"), **ATO**, **ATC**. Lệnh có hiệu lực trong ngày; hết phiên chưa khớp → hết hiệu lực. |
| BR-34 | Chỉ nhận lệnh trong giờ giao dịch của sàn tương ứng. Ngoài giờ: từ chối với lý do "ngoài phiên" (không có lệnh đặt trước ở giai đoạn đầu). **Ngoại lệ:** lệnh điều kiện F-26 được tồn tại qua đêm nhưng chỉ kích hoạt trong phiên (BR-136). |
| BR-35 | ATO chỉ được đặt trong phiên ATO, ATC chỉ trong phiên ATC; lệnh thị trường không đặt được trong phiên ATO/ATC. |
| BR-36 | Giá LO phải đúng bước giá và nằm trong biên độ trần–sàn của ngày. |
| BR-37 | Khi đặt lệnh mua: phong tỏa tiền = giá × khối lượng + phí ước tính (lệnh thị trường dùng giá trần). Khi đặt lệnh bán: phong tỏa chứng khoán khả dụng. Hủy/hết hiệu lực → giải tỏa. |
| BR-38 | Sửa lệnh = hủy + đặt lại (đơn giản hóa). |
| BR-39 | Mỗi lệnh có mã do client tạo; gửi trùng mã → trả về lệnh cũ, không tạo lệnh mới. |

### 6.3 Luật khớp lệnh giả lập

| Mã | Luật |
|---|---|
| BR-40 | **LO mua** khớp khi giá khớp thị trường ≤ giá đặt; **LO bán** khi ≥ giá đặt. Giá khớp ghi nhận = **giá đặt**. |
| BR-41 | **Lệnh thị trường** khớp ngay tại giá khớp gần nhất ± trượt giá 0,1% (bất lợi cho người đặt), không vượt trần/sàn. |
| BR-42 | **ATO/ATC** khớp toàn bộ tại giá mở cửa/đóng cửa chính thức của phiên. |
| BR-43 | Khối lượng khớp của một lệnh trong mỗi nến 1 phút ≤ **10%** khối lượng thật của nến đó; phần còn lại chờ nến sau (khớp một phần). |
| BR-44 | Mã không có giao dịch trong phiên → lệnh không khớp. |
| BR-45 | Lệnh đặt bằng giá trần (mua) khi mã đang dư mua trần, hoặc giá sàn (bán) khi dư bán sàn, vẫn khớp theo BR-40 — chấp nhận lạc quan hơn thực tế (đã ghi nhận là giới hạn của D2). |

### 6.4 Cổ phiếu, ETF, chứng quyền (tài khoản cơ sở)

| Thông số | Cổ phiếu/ETF | Chứng quyền |
|---|---|---|
| Lô giao dịch ⚠ | 100 (HOSE, HNX); 100 (UPCoM). Lô lẻ 1–99 **không hỗ trợ** ở giai đoạn đầu | 100 ⚠ |
| Bước giá HOSE ⚠ | < 10.000: 10đ; 10.000–49.950: 50đ; ≥ 50.000: 100đ (ETF: 10đ) | 10đ |
| Bước giá HNX/UPCoM ⚠ | 100đ | — |
| Biên độ ⚠ | HOSE ±7%, HNX ±10%, UPCoM ±15% | Theo công thức của sàn dựa trên biên độ mã cơ sở và tỷ lệ chuyển đổi |
| Phí giao dịch | 0,15% giá trị khớp (cấu hình) | 0,15% |
| Thuế bán | 0,1% giá trị bán | 0,1% |
| Thanh toán | T+2: chứng khoán mua về được bán từ **phiên T+2** (sau khi về tài khoản theo lịch giao dịch) | T+2 |

| Mã | Luật |
|---|---|
| BR-46 | Không bán quá số lượng khả dụng (không bán khống, không margin). |
| BR-47 | **Quyền cổ tức tiền:** người giữ cổ phiếu tại cuối ngày trước ngày GDKHQ được cộng tiền vào ngày thanh toán (nếu không có dữ liệu ngày thanh toán: ngày GDKHQ + 15 ngày giao dịch ⚠ cấu hình). |
| BR-48 | **Cổ tức bằng cổ phiếu / thưởng:** cộng cổ phiếu (làm tròn xuống, bỏ phần lẻ) vào ngày GDKHQ dưới dạng "chờ về", được bán sau N ngày giao dịch (cấu hình, mặc định 20 ⚠). |
| BR-49 | **CW đáo hạn:** ngừng giao dịch trước ngày đáo hạn theo quy định ⚠; tại ngày đáo hạn, vị thế được thanh toán bằng tiền = max(0, giá thanh toán − giá thực hiện) × số CW / tỷ lệ chuyển đổi, trong đó giá thanh toán = bình quân giá đóng cửa mã cơ sở 5 phiên trước ngày đáo hạn ⚠. Trừ thuế theo quy định ⚠. |
| BR-50 | Mã bị hủy niêm yết: vị thế bị "đóng băng" tại giá đóng cửa cuối cùng, không bán được; hiển thị cảnh báo. |

### 6.5 Hợp đồng tương lai chỉ số VN30 (tài khoản phái sinh)

| Thông số ⚠ | Giá trị |
|---|---|
| Hợp đồng | 4 kỳ hạn đồng thời: tháng hiện tại, tháng kế tiếp, 2 quý cuối tiếp theo (mã dạng `VN30F2412`; bí danh `VN30F1M`, `VN30F2M`, `VN30F1Q`, `VN30F2Q`) |
| Hệ số nhân | 100.000 đ/điểm |
| Bước giá | 0,1 điểm |
| Biên độ | ±7% so với giá tham chiếu |
| Giờ giao dịch | ATO 8:45–9:00 · liên tục 9:00–11:30, 13:00–14:30 · ATC 14:30–14:45 |
| Ngày giao dịch cuối cùng | Thứ Năm tuần thứ ba của tháng đáo hạn (lùi nếu nghỉ lễ) |
| Giá thanh toán cuối cùng | Giá đóng cửa chỉ số VN30 ngày giao dịch cuối cùng |
| Ký quỹ ban đầu | **17%** giá trị hợp đồng (cấu hình) |
| Phí | 20.000 đ/hợp đồng/chiều (gộp phí CTCK + phí sàn, cấu hình); thuế 0,05% × giá trị danh nghĩa × tỷ lệ ký quỹ ⚠ |

| Mã | Luật |
|---|---|
| BR-51 | Được mở vị thế **mua (long)** và **bán (short)**; giao dịch **T+0** (đóng vị thế trong ngày). Vị thế ròng theo từng hợp đồng (mua 2 rồi bán 3 = short 1). |
| BR-52 | Mở vị thế mới chỉ khi **tài sản ròng − ký quỹ đang dùng ≥ ký quỹ yêu cầu của lệnh**. |
| BR-53 | **Lãi/lỗ hằng ngày (mark-to-market):** cuối mỗi ngày, lãi/lỗ = (giá thanh toán hằng ngày − giá vốn hoặc giá thanh toán hôm trước) × số HĐ × 100.000, ghi trực tiếp vào tiền. Giá thanh toán hằng ngày = giá đóng cửa của hợp đồng. |
| BR-54 | **Tỷ lệ sử dụng tài sản ký quỹ** = ký quỹ yêu cầu / tài sản ròng. ≥ **80%**: cảnh báo (gửi thông báo). ≥ **90%** trong phiên: hệ thống **tự động đóng vị thế** (lệnh thị trường) tới khi về dưới 80%. Ngưỡng cấu hình được. |
| BR-55 | Tới ngày giao dịch cuối cùng, vị thế còn mở được **tất toán bằng tiền** theo giá thanh toán cuối cùng. |

**AC mẫu:** long 1 HĐ VN30F1M tại 1.300,0; đóng cửa 1.310,0 → cuối ngày tiền +1.000.000 đ (trừ phí/thuế); short 2 HĐ, giá tăng làm tỷ lệ ký quỹ vượt 90% → hệ thống đóng ít nhất 1 HĐ và gửi thông báo.

---

## 7. F-11 — Cảnh báo

**Loại điều kiện:**

| Nhóm | Ví dụ |
|---|---|
| Giá | Giá ≥ / ≤ X; biến động trong ngày ≥ ±Y%; chạm trần/sàn |
| Khối lượng | Khối lượng ≥ k × Volume MA(n) |
| Chỉ báo vs ngưỡng | RSI(14) < 30; Stochastic %K > 80; giá ra ngoài dải Bollinger |
| Chỉ báo cắt nhau | SMA(20) cắt lên SMA(50); MACD cắt xuống signal; giá cắt SMA(200) |
| Kết hợp | Tối đa **3 điều kiện** nối bằng VÀ (AND) |
| Phái sinh | Basis (F1M − VN30) vượt ngưỡng; tỷ lệ ký quỹ ≥ X% (cảnh báo hệ thống, luôn bật) |

| Mã | Luật |
|---|---|
| BR-60 | Tối đa **50 cảnh báo đang bật**/người. |
| BR-61 | Khung đánh giá: **1 phút** hoặc **1 ngày**. Điều kiện chỉ báo/cắt nhau chỉ đánh giá khi **nến đóng**. Điều kiện giá đơn ("giá ≥ X") đánh giá theo từng tick. |
| BR-62 | "Cắt lên" nghĩa là ở nến trước A ≤ B và ở nến hiện tại A > B (tương tự cho "cắt xuống"). |
| BR-63 | Chế độ lặp: **một lần** (tự tắt sau khi bắn) · **mỗi lần thỏa điều kiện, tối đa 1 lần/nến** · **tối đa 1 lần/ngày**. Thời gian nghỉ (cooldown) tối thiểu 5 phút. |
| BR-64 | Cảnh báo có hạn dùng mặc định 90 ngày; hết hạn tự tắt và báo người dùng. |
| BR-65 | Một cảnh báo không bao giờ bắn 2 lần cho cùng một nến, kể cả khi hệ thống khởi động lại. |
| BR-66 | Cảnh báo đặt trên hợp đồng đáo hạn / mã hủy niêm yết tự tắt. |

**AC:** tạo "SMA(20) cắt lên SMA(50), khung 1D" trên FPT → khi phiên đóng có cắt lên, nhận đúng 1 thông báo trên mỗi kênh đã bật trong vòng 5 phút sau khi nến ngày được chốt.

---

## 8. F-12, F-13 — Thông báo

| Kênh | Cách kích hoạt | Ghi chú |
|---|---|---|
| **In-app** | Luôn bật | Chuông thông báo + toast; lưu 30 ngày |
| **Email** | Mặc định bật sau khi xác thực email | Có link hủy nhận trong mọi email |
| **Telegram** | Người dùng bấm "Kết nối Telegram" → mở bot với mã liên kết dùng 1 lần (hết hạn 10 phút) | Gỡ kết nối từ web hoặc gõ `/stop` |
| **Web Push** | Người dùng cho phép thông báo trình duyệt | Theo từng trình duyệt/thiết bị |

| Mã | Luật |
|---|---|
| BR-70 | Người dùng chọn kênh cho từng **loại** thông báo: cảnh báo giá, khớp lệnh, cảnh báo ký quỹ, đáo hạn, bộ lọc, thi đấu, hệ thống. |
| BR-71 | **Giờ yên lặng** (mặc định 22:00–07:00, tắt được): không gửi email/Telegram/Push; gom vào bản tóm tắt gửi lúc 07:00. Cảnh báo ký quỹ không bị chặn. |
| BR-72 | **Gom nhóm email:** > 3 thông báo cho cùng người trong 5 phút → gộp thành 1 email. |
| BR-73 | Giới hạn email: 20/người/ngày; vượt → chỉ gửi in-app và báo một lần "đã đạt giới hạn email hôm nay". |
| BR-74 | Gửi thất bại được thử lại tối đa 5 lần trong 1 giờ; Telegram/Push trả lỗi "người dùng đã chặn/hết hạn" → tự gỡ kênh đó. |

---

## 9. F-14, F-15 — Screener

**Tiêu chí cơ bản:** vốn hóa, P/E, P/B, EPS (TTM), ROE, ROA, tăng trưởng doanh thu/lợi nhuận (YoY, quý gần nhất), tỷ suất cổ tức, giá trị giao dịch bình quân 20 phiên, sàn, ngành.

**Tiêu chí kỹ thuật:** giá so với SMA(20/50/200); RSI(14) trong khoảng; MACD cắt lên/xuống trong N phiên gần nhất; giá chạm/vượt dải Bollinger; khối lượng đột biến (≥ k × Volume MA20); tăng/giảm % trong 1 tuần/1 tháng/3 tháng; đỉnh/đáy 52 tuần.

| Mã | Luật |
|---|---|
| BR-80 | Screener áp dụng cho **cổ phiếu và ETF**; CW và phái sinh có bộ lọc riêng đơn giản (theo mã cơ sở, ngày đáo hạn, ITM/OTM). |
| BR-81 | Chỉ số tài chính phụ thuộc giá (vốn hóa, P/E, P/B) cập nhật mỗi phút trong phiên; chỉ số theo BCTC cập nhật khi có báo cáo mới. |
| BR-82 | Ngân hàng, chứng khoán, bảo hiểm có cấu trúc BCTC riêng: chỉ tiêu không áp dụng hiển thị "—", không tính thay bằng số gần đúng. EPS ≤ 0 → P/E hiển thị "—". |
| BR-83 | Tối đa 10 điều kiện/bộ lọc, 20 bộ lọc đã lưu/người. Có bộ lọc mẫu (ví dụ "Giá trị", "Tăng trưởng", "Động lượng"). |
| BR-84 | **Theo dõi bộ lọc:** sau mỗi phiên, so sánh kết quả với phiên trước → gửi thông báo danh sách mã **mới vào** / **mới ra**. |
| BR-85 | Kết quả sắp xếp theo bất kỳ cột nào, xuất CSV (đã đăng nhập). |

---

## 10. F-16, F-18 — Dashboard, hiệu suất, thi đấu

### Dashboard cá nhân hóa (F-16)
- Widget: tổng quan tài khoản (NAV, lãi/lỗ ngày, lãi/lỗ tổng), biểu đồ hiệu suất so sánh, phân bổ theo ngành/loại tài sản, watchlist mini, cảnh báo gần đây, chỉ số thị trường, top tăng/giảm, kết quả bộ lọc theo dõi.
- Người dùng thêm/bớt/kéo thả widget; bố cục lưu theo tài khoản.

**So sánh hiệu suất:**
- Đường danh mục (tài khoản cơ sở, phái sinh, hoặc gộp) so với **VN-Index, VN30, HNX-Index**; tất cả chuẩn hóa về 100 tại ngày bắt đầu.
- Khoảng thời gian: 1 tuần, 1 tháng, 3 tháng, 6 tháng, từ đầu năm, 1 năm, từ đầu giai đoạn.

**Định nghĩa chỉ số** (BR-90 — mọi nơi dùng đúng công thức này):

| Chỉ số | Công thức |
|---|---|
| NAV | Tiền + Σ (khối lượng × giá đóng cửa) + chứng khoán chờ về + (phái sinh) lãi/lỗ chưa chốt |
| Lợi nhuận theo thời gian (TWR) | r_t = (NAV_t − dòng tiền_t) / NAV_{t−1} − 1; tích lũy ∏(1 + r_t) − 1. Cổ tức **tính là lợi nhuận** (không phải dòng tiền); reset không phải dòng tiền mà **bắt đầu giai đoạn mới** (BR-31) |
| Max drawdown | max over t của (đỉnh NAV trước t − NAV_t) / đỉnh NAV trước t |
| Độ biến động năm | độ lệch chuẩn r_t × √250 |
| Sharpe | (TB r_t − r_f/250) / độ lệch chuẩn r_t × √250; r_f = lãi tiền gửi 12 tháng cấu hình (mặc định 5%/năm ⚠) |
| Beta | cov(r_danh mục, r_VN-Index) / var(r_VN-Index), trên tối thiểu 20 phiên |
| Alpha (đơn giản) | Lợi nhuận danh mục − Lợi nhuận VN-Index cùng kỳ |

### Thi đấu theo mùa (F-18)

| Mã | Luật |
|---|---|
| BR-91 | Admin tạo **mùa thi đấu**: tên, ngày bắt đầu/kết thúc (mặc định 1 tháng), loại tài sản cho phép (cơ sở / phái sinh), vốn ban đầu, luật riêng. |
| BR-92 | Người dùng đăng ký trước khi mùa bắt đầu → được cấp **tài khoản thi đấu riêng**, tách khỏi tài khoản cá nhân; không reset được. |
| BR-93 | Xếp hạng theo **TWR** của tài khoản thi đấu; điều kiện được xếp hạng: ≥ 5 lệnh khớp và ≥ 3 mã khác nhau trong mùa. Hòa → max drawdown nhỏ hơn đứng trên. |
| BR-94 | Bảng xếp hạng cập nhật mỗi ngày sau 16:00 (mùa thị trường khác: BR-199); hiển thị nickname, TWR, max drawdown, số lệnh — **không hiển thị chi tiết vị thế** trong khi mùa đang diễn ra; sau khi kết thúc, top 10 công khai danh sách lệnh. |
| BR-95 | Chống gian lận: 1 người 1 tài khoản (theo email đã xác thực); admin có thể loại người chơi kèm lý do. |
| BR-96 | Bảng xếp hạng thường trực (ngoài mùa) cho tài khoản cá nhân: chỉ người dùng **chủ động bật** "công khai hiệu suất" mới xuất hiện; xếp theo TWR 1 tháng và 3 tháng. |

---

## 11. F-17 — Backtest

**Định nghĩa chiến lược** bằng biểu mẫu (dùng chung ngôn ngữ điều kiện với cảnh báo):
- **Vũ trụ mã:** 1 mã, một watchlist, hoặc kết quả một bộ lọc (tại ngày bắt đầu).
- **Điều kiện vào lệnh** (≤ 3 điều kiện AND), **điều kiện thoát** (≤ 3 điều kiện OR) + tùy chọn chốt lời %, cắt lỗ %, giữ tối đa N phiên.
- **Quản lý vốn:** % NAV mỗi vị thế (mặc định 10%), tối đa số vị thế đồng thời (mặc định 10).
- **Khung:** nến ngày (1D) ở giai đoạn đầu.

| Mã | Luật |
|---|---|
| BR-100 | **Chống nhìn trước tương lai:** tín hiệu tính trên giá đóng cửa phiên t, khớp tại **giá mở cửa phiên t+1**. |
| BR-101 | Áp dụng cùng luật như giao dịch giả lập: lô 100, phí, thuế, T+2 (không bán trước T+2), biên độ (không khớp nếu giá mở cửa ở trần khi mua / ở sàn khi bán). |
| BR-102 | Dùng **giá điều chỉnh** cho tín hiệu; cổ tức tiền được cộng vào tiền. **Câu hỏi mở:** hệ thống chỉ lưu giá điều chỉnh (BR-21 sau P1), nên cộng thêm cổ tức tiền khi backtest sẽ tính trùng; chốt cách xử lý khi lập kế hoạch P7. |
| BR-103 | Khoảng thời gian tối đa 10 năm; vũ trụ tối đa 100 mã. |
| BR-104 | Kết quả: đường vốn so với VN-Index, các chỉ số ở BR-90, tỷ lệ thắng, lãi/lỗ trung bình mỗi lệnh, số lệnh, danh sách lệnh. Lưu 20 lần chạy gần nhất/người. |
| BR-105 | Giới hạn 10 lần chạy/người/ngày; chạy bất đồng bộ, báo khi xong (in-app). |
| BR-106 | Mọi kết quả hiển thị cảnh báo: *"Kết quả quá khứ không đảm bảo kết quả tương lai; mô phỏng không tính trượt giá thực tế và thanh khoản."* |
| BR-107 | Backtest phái sinh: **không hỗ trợ** ở giai đoạn đầu. |

---

## 12. F-19 — Quản trị

- **Người dùng:** tìm kiếm, khóa/mở khóa, xem số liệu sử dụng (không xem mật khẩu).
- **Dữ liệu:** trạng thái các job (lần chạy, thời lượng, số dòng, lỗi), độ tươi mỗi bảng, danh sách lỗi chất lượng dữ liệu, chạy lại job cho một ngày/mã.
- **Nguồn realtime:** nguồn đang dùng, độ trễ, chuyển nguồn thủ công.
- **Luật thị trường:** chỉnh thông số ⚠ (phí, thuế, biên độ, bước giá, tỷ lệ ký quỹ, ngưỡng cảnh báo ký quỹ) có ngày hiệu lực — thay đổi không áp dụng hồi tố.
- **Thi đấu:** tạo/sửa mùa trước khi bắt đầu, loại người chơi.
- **Thông báo hệ thống:** banner trên web (bảo trì, sự cố dữ liệu).

---

## 13. Giới hạn & hạn mức (tổng hợp)

| Hạng mục | Giới hạn |
|---|---|
| Watchlist | 10 danh sách × 100 mã |
| Cảnh báo đang bật | 50 |
| Bộ lọc đã lưu | 20 (10 điều kiện/bộ lọc) |
| Email | 20/người/ngày |
| Backtest | 10 lần/ngày, 20 kết quả lưu, 10 năm, 100 mã |
| Reset tài khoản cá nhân | 1 lần/7 ngày |
| Kết nối realtime | 5 kết nối, 200 kênh/kết nối |
| Đổi nickname | 1 lần/30 ngày |
| Hình vẽ biểu đồ | 200/mã, 50 mã (BR-111) |
| Mã so sánh trên biểu đồ | 3 |
| Lệnh điều kiện đang chờ | 50/tài khoản, hiệu lực ≤ 30 ngày giao dịch (BR-137) |
| Xuất CSV giao dịch | 10 lần/ngày (BR-142) |
| Ghi chú nhật ký | 2.000 ký tự/lệnh (BR-141) |
| Tin tức lưu trữ | 90 ngày (BR-152) |

---

## 14. Ảnh hưởng tới kiến trúc và lộ trình

**Kiến trúc (`docs/architecture.md`) cần bổ sung:**
- Bảng `instruments` thay cho `symbols` đơn thuần: thêm loại `etf`, `cw`, `future`, `index`; thông tin riêng của CW (mã cơ sở, tỷ lệ chuyển đổi, giá thực hiện, ngày đáo hạn) và hợp đồng tương lai (tháng đáo hạn, ngày giao dịch cuối, hệ số nhân).
- Tài khoản phái sinh: ký quỹ, mark-to-market cuối ngày, job tự động đóng vị thế khi vượt ngưỡng (chạy trong stream-processor), job đáo hạn.
- Job quyền cổ tức áp vào vị thế giả lập; job đáo hạn CW.
- Module `backtest` (Python, DuckDB trên Parquet) chạy qua hàng đợi việc; module `competition`.
- Notifier thêm adapter Telegram và Web Push (VAPID).
- Schema P0 (bảng `symbols`) cần đổi trước khi code: thêm cột `kind` mở rộng và bảng chi tiết CW/HĐTL.

**Lộ trình đề xuất (≈ 20 tuần, thay cho 14 tuần):**

| Phase | Nội dung | Tuần |
|---|---|---|
| P0 | Nền móng dữ liệu (nến ngày cổ phiếu, ETF, chỉ số; danh mục CW và HĐTL) | 1–2 |
| P1 | Lịch sử + biểu đồ + 8 chỉ báo + sự kiện quyền | 3–5 |
| P2 | Realtime + tài khoản người dùng + watchlist | 6–8 |
| P3 | Giao dịch giả lập cơ sở (cổ phiếu, ETF, CW), quyền cổ tức, đáo hạn CW | 9–11 |
| P4 | Giao dịch giả lập phái sinh (ký quỹ, mark-to-market, đóng vị thế bắt buộc, đáo hạn) | 12–13 |
| P5 | Cảnh báo + 4 kênh thông báo | 14–15 |
| P6 | Screener + dashboard hiệu suất | 16–17 |
| P7 | Backtest + thi đấu | 18–19 |
| P8 | Hoàn thiện vận hành (giám sát, load test, sao lưu, triển khai) | 20 |
| P9 | F-31 thị trường quốc tế (sau lộ trình chính; chi tiết §18.11) | sau 20 |

**Bổ sung cho F-20…F-30 (2026-11-30):**
- Worker `matcher` thêm bộ kích hoạt lệnh điều kiện (F-26) trên `md:bars:1m`, dùng chung cơ chế "đúng một lần" với cảnh báo (BR-65, BR-138).
- Bảng lưu cấu hình biểu đồ + hình vẽ (F-20), ghi chú lệnh (F-27), tin tức (F-29), bài blog (F-30).
- Job Dagster lấy RSS tin tức mỗi 15 phút (F-29).
- Trang chủ, tin tức, blog phải đọc được bởi máy tìm kiếm: `apps/web` là SPA nên cần prerender hoặc render phía server cho các route công khai này. Chốt cách làm ở technical-design trước P6.

**Thứ tự cắt khi thiếu thời gian:** F-31 (thị trường quốc tế, cắt P9.3 rồi P9.2 rồi toàn bộ) → F-18 (thi đấu) → F-26 lệnh điều kiện → F-13 Web Push → F-10 phái sinh → F-17 backtest. F-23 và F-25 tự bỏ nếu spike đầu P7 cho thấy nguồn không có dữ liệu (BR-125, BR-130). Không cắt F-01…F-08, F-11, F-12, F-14…F-16 (yêu cầu bắt buộc).

---

## 15. Rủi ro nghiệp vụ

| Rủi ro | Ứng phó |
|---|---|
| Nguồn miễn phí thiếu dữ liệu CW (tỷ lệ chuyển đổi, giá thực hiện) hoặc HĐTL lịch sử | Kiểm tra trong spike P2; thiếu thì nhập tay danh mục CW (vài trăm mã, đổi theo đợt phát hành) qua trang admin |
| Luật thị trường thay đổi (lô, biên độ, T+…) | Mọi thông số trong cấu hình có ngày hiệu lực (F-19) |
| Người dùng hiểu nhầm là khuyến nghị đầu tư | Điều khoản BR-07, cảnh báo BR-106, không có tính năng "gợi ý mua/bán" |
| Phạm vi lớn so với thời gian | Thứ tự cắt ở §14 |
| Bản quyền tin tức (F-29) | Chỉ dùng nguồn có RSS công khai, chỉ hiển thị tiêu đề + tóm tắt do nguồn cung cấp + liên kết; gỡ nguồn ngay khi có yêu cầu. Nguồn quốc tế qua cùng kiểm tra trước khi bật khu vực (BR-166) |
| Điều khoản nguồn giá quốc tế không cho hiển thị lại (F-31) | Chủ dự án chấp nhận rủi ro (§18.11): chỉ public ở giai đoạn cuối, ghi nguồn, demo trên replay; nhà cung cấp yêu cầu gỡ hoặc API bị chặn → tạm dừng thị trường đó |
| Bài blog nhận định bị hiểu là khuyến nghị (F-30) | Cảnh báo BR-158 trên mọi bài nhận định; không có bài "nên mua/bán mã X" |

---

## 16. Đã xác nhận (2026-11-21)

1. Vốn ảo ban đầu: **1 tỷ** (cơ sở) và **500 triệu** (phái sinh).
2. Thi đấu: mùa mặc định **1 tháng**, xếp hạng theo **TWR**.
3. Lộ trình **≈ 20 tuần** (P0–P8) với thứ tự cắt ở §14.

Lựa chọn kỹ thuật cho từng chức năng: `docs/technical-design.md`.

---

## 17. Chức năng bổ sung F-20…F-30 (duyệt 2026-11-30)

**Nguồn:** so sánh với TradingView (biểu đồ), SSI iBoard, FireAnt, Vietstock, CafeF, Simplize, 24HMoney (dữ liệu thị trường, phân tích cơ bản, trải nghiệm giao dịch). Chỉ giữ chức năng **phụ** chưa có trong F-01…F-19 và không vi phạm non-goals ở §0.

**Tiêu chí chọn:** (1) tận dụng dữ liệu đã có (`ohlcv_1m`, `quote:*`, `adjustment_events`, sổ cái giao dịch); (2) tăng giá trị riêng cho sản phẩm *giả lập học tập*; (3) không thêm nguồn dữ liệu trả phí.

Đã duyệt ngày 2026-11-30 (quyết định ở §17.12). Phase ở §2, giới hạn ở §13, thứ tự cắt ở §14.

### 17.1 F-20 — Công cụ biểu đồ nâng cao

- **Công cụ vẽ:** đường xu hướng, đường ngang, đường dọc, kênh song song, hình chữ nhật, Fibonacci thoái lui, ghi chú chữ.
- **Loại biểu đồ:** nến, đường, vùng, Heikin-Ashi.
- **So sánh mã:** chồng tối đa 3 mã/chỉ số lên biểu đồ chính, quy về % thay đổi từ nến đầu tiên đang hiển thị.
- **Lưu cấu hình:** chỉ báo + tham số, loại biểu đồ, hình vẽ được lưu theo tài khoản và theo mã; khách lưu trên trình duyệt.

| Mã | Luật |
|---|---|
| BR-110 | Hình vẽ gắn với **mã** (không gắn khung thời gian): vẽ ở 1D vẫn thấy ở 1h, toạ độ là (thời điểm, giá). |
| BR-111 | Tối đa **200 hình vẽ/mã** và **50 mã có hình vẽ**/người. |
| BR-112 | Hình vẽ trên mã có giá điều chỉnh lưu theo **giá điều chỉnh tại lúc vẽ**; khi có sự kiện điều chỉnh mới, hình vẽ cũ **không tự dời** và được đánh dấu "trước điều chỉnh ngày …". |
| BR-113 | Đồng bộ cấu hình giữa thiết bị theo cùng cơ chế BR-11 (≤ 2 giây, server thắng khi xung đột). |
| BR-114 | Heikin-Ashi chỉ là cách hiển thị; chỉ báo và khớp lệnh luôn dùng nến thật (giữ BR-24). |

### 17.2 F-21 — Lệnh, vị thế và sự kiện trên biểu đồ

- Đường **giá vốn** của vị thế đang giữ; đường **lệnh chờ** (LO, lệnh điều kiện F-26) kèm khối lượng, hủy nhanh từ biểu đồ.
- **Điểm khớp** (mũi tên mua/bán) tại nến khớp của giai đoạn tài khoản hiện tại (BR-31).
- **Mốc sự kiện** trên trục thời gian: GDKHQ cổ tức tiền/cổ phiếu, phát hành thêm (từ `adjustment_events`), ngày giao dịch cuối CW/HĐTL.
- Với HĐTL: đường **giá thanh lý ước tính** theo ngưỡng ký quỹ hiện hành.

| Mã | Luật |
|---|---|
| BR-115 | Lớp giao dịch chỉ hiển thị dữ liệu của **chính người dùng**; khách không thấy. Bật/tắt từng lớp. |
| BR-116 | Kéo đường lệnh chờ để đổi giá = hủy + đặt lại (BR-38), phải qua cùng kiểm tra BR-36/BR-37; không có bước xác nhận thì không gửi. |
| BR-117 | Giá vốn hiển thị dùng đúng công thức trong sổ cái (BR-32), đã gồm phí. |

### 17.3 F-22 — Trang chủ và tổng quan thị trường

**Trang chủ `/`** thay cho trang tìm mã hiện tại. Khách thấy theo thứ tự: chỉ số chính (VN-Index, VN30, HNX-Index, UPCoM-Index) → tổng quan thị trường bên dưới → tin mới (F-29) → bài blog mới (F-30) → lời mời đăng ký. Ô tìm mã vẫn nằm trên thanh điều hướng.

| Mã | Luật |
|---|---|
| BR-118 | Người dùng đã đăng nhập thấy cùng trang chủ cho tới khi có F-16; từ đó mặc định mở dashboard, có thể chọn lại trang chủ trong cài đặt. |
| BR-119 | Khối nào chưa có dữ liệu (ví dụ F-30 chưa có bài) thì ẩn, không hiển thị khung trống. |

**Tổng quan thị trường** (trên trang chủ, trang đầy đủ ở `/market`, đồng thời là nguồn dữ liệu cho widget F-16):
- **Độ rộng:** số mã tăng / giảm / đứng giá / trần / sàn theo sàn.
- **Top mã:** tăng, giảm mạnh nhất; giá trị giao dịch lớn nhất; **khối lượng đột biến** (KL phiên ≥ k × Volume MA(20) ở cùng thời điểm trong ngày).
- **Mã ảnh hưởng chỉ số:** đóng góp điểm vào VN-Index/VN30.
- **Heatmap:** ô theo vốn hóa, màu theo % thay đổi, nhóm theo ngành; lọc theo sàn hoặc VN30.

| Mã | Luật |
|---|---|
| BR-120 | Cập nhật trong phiên tối đa **mỗi 5 giây**; ngoài phiên hiển thị số liệu chốt phiên gần nhất (như F-02). |
| BR-121 | Top mã chỉ tính mã có **giá trị giao dịch ≥ ngưỡng cấu hình** (mặc định 1 tỷ đ/phiên ⚠) để loại mã thanh khoản thấp. |
| BR-122 | Đóng góp điểm = (giá − tham chiếu) × số CP tính chỉ số × hệ số free-float / hệ số chia. Thiếu dữ liệu free-float thì **ẩn** mục này, không ước lượng. |
| BR-200 | Mỗi thị trường quốc tế có trang toàn cảnh riêng, mở từ thanh chọn hai tầng: khu vực (VN · Mỹ · EU · Nhật), rồi sàn với EU (XETRA · LSE · Euronext Paris). Trang toàn cảnh VN giữ nguyên như F-22. |
| BR-203 | Heatmap của thị trường quốc tế có kích thước theo **giá trị giao dịch**, không theo vốn hóa, và ghi rõ điều đó trên trang. |

### 17.4 F-23 — Khối ngoại và chi tiết khớp lệnh

- **Khối ngoại:** KL/GT mua, bán, ròng theo mã (trong ngày + lịch sử ngày); top mua/bán ròng toàn thị trường. Cột khối ngoại trên bảng giá F-02.
- **Time & sales:** danh sách khớp gần nhất của mã (thời gian, giá, KL, mua/bán chủ động).

| Mã | Luật |
|---|---|
| BR-125 | Chỉ làm khi nguồn DNSE trả dữ liệu khối ngoại; không có thì **bỏ F-23**, không lấy nguồn khác chỉ cho mục này. Xác định bằng spike khi bắt đầu làm (đầu P7). |
| BR-126 | Mua/bán chủ động lấy theo cờ của nguồn nếu có; nếu không, suy ra từ so sánh giá khớp với giá mua/bán tốt nhất ngay trước đó và **ghi chú là ước lượng**. |
| BR-127 | Time & sales giữ **phiên hiện tại + 1 phiên trước**, tối đa 500 dòng hiển thị; không lưu lâu dài ngoài bronze Parquet. |

### 17.5 F-24 — Lịch sự kiện

- Lịch theo tuần/tháng: GDKHQ, ngày thanh toán cổ tức, ngày giao dịch cuối và đáo hạn CW/HĐTL, ngày nghỉ lễ từ `trading_calendar`.
- Lọc theo watchlist hoặc danh mục đang giữ.

| Mã | Luật |
|---|---|
| BR-128 | Nguồn sự kiện là dữ liệu đã đồng bộ cho xử lý quyền (DNSE + CSV thủ công); lịch không có nguồn riêng. |
| BR-129 | Sự kiện thuộc mã đang giữ có thể kích hoạt thông báo trước 1 phiên qua kênh F-12/F-13 (người dùng bật). |

### 17.6 F-25 — Phân tích cơ bản mở rộng

- **BCTC nhiều kỳ:** KQKD, CĐKT, LCTT theo quý và năm (tối đa 5 năm), biểu đồ xu hướng doanh thu, lợi nhuận, biên lợi nhuận.
- **So sánh cùng ngành:** bảng P/E, P/B, ROE, tăng trưởng của các mã cùng ngành, trung vị ngành.
- **Hồ sơ DN:** cổ đông lớn, lịch sử chia cổ tức.
- Tin tức theo mã: lấy từ F-29 (§17.10).

| Mã | Luật |
|---|---|
| BR-130 | Phụ thuộc nguồn dữ liệu cơ bản miễn phí và điều khoản "phi thương mại" (D1). Spike đầu P7 không tìm được nguồn đủ tin cậy thì **bỏ F-25**. |
| BR-131 | Mọi số liệu ghi rõ **kỳ báo cáo** và **nguồn**; trung vị ngành chỉ tính khi ngành có ≥ 5 mã có dữ liệu. |

### 17.7 F-26 — Lệnh điều kiện

- **Cắt lỗ (stop):** khi giá khớp ≤ giá kích hoạt (bán) hoặc ≥ (mua, cho HĐTL) → gửi lệnh LO hoặc lệnh thị trường.
- **Chốt lời:** khi giá ≥ giá kích hoạt → gửi lệnh bán.
- **OCO:** một cặp cắt lỗ + chốt lời; một bên kích hoạt thì bên kia tự hủy.
- Đặt kèm ngay khi đặt lệnh mua, hoặc đặt riêng cho vị thế đang giữ.

| Mã | Luật |
|---|---|
| BR-135 | Lệnh điều kiện lưu trên server, **không phong tỏa** tiền/chứng khoán cho tới khi kích hoạt; khi kích hoạt tạo lệnh thường và đi qua toàn bộ BR-33…BR-45. Không đủ tiền/CK khả dụng lúc kích hoạt → lệnh bị từ chối và báo người dùng. |
| BR-136 | Chỉ kích hoạt trong **phiên khớp lệnh liên tục**, theo giá khớp của nến 1 phút (cùng nguồn với bộ khớp); không kích hoạt trong ATO/ATC. Đây là ngoại lệ có kiểm soát của BR-34 (lệnh tồn tại ngoài phiên nhưng chỉ chạy trong phiên). |
| BR-137 | Hiệu lực tối đa **30 ngày giao dịch**; hết hạn tự hủy. Tối đa **50 lệnh điều kiện đang chờ**/tài khoản. |
| BR-138 | Mỗi lệnh điều kiện kích hoạt **đúng một lần**, kể cả khi hệ thống khởi động lại (cùng yêu cầu idempotent với BR-39/BR-65). |
| BR-139 | Lệnh bán điều kiện chỉ đặt cho chứng khoán đã sở hữu; cổ phiếu chưa về (T+2) vẫn đặt được nhưng chỉ kích hoạt khi đã khả dụng. |

### 17.8 F-27 — Nhật ký giao dịch và thống kê theo lệnh

- Ghi chú cho mỗi lệnh: lý do vào lệnh, kế hoạch thoát, nhãn chiến lược tự đặt; sửa được sau khi đóng vị thế.
- **Thống kê theo lệnh** (bổ sung cho BR-90 vốn tính theo NAV): tỷ lệ thắng, lãi/lỗ trung bình, lệnh lãi/lỗ lớn nhất, thời gian giữ trung bình, lãi/lỗ theo mã và theo nhãn chiến lược.
- **Xuất CSV:** lịch sử lệnh, khớp lệnh, sổ cái tiền của giai đoạn đang chọn.

| Mã | Luật |
|---|---|
| BR-140 | "Một giao dịch" = từ lúc mở vị thế tới khi vị thế về 0 (theo FIFO); lãi/lỗ đã gồm phí và thuế. Dùng chung định nghĩa với BR-104 của backtest. |
| BR-141 | Ghi chú ≤ 2.000 ký tự/lệnh, chỉ chủ tài khoản xem; không xuất hiện ở bảng xếp hạng (BR-94). |
| BR-142 | Xuất CSV tối đa **10 lần/người/ngày**, mỗi file ≤ 1 giai đoạn tài khoản. |

### 17.9 F-28 — Tiện ích giao diện

- **Giao diện tối/sáng**, mặc định theo hệ điều hành; giữ quy ước màu VN của F-02 ở cả hai chế độ.
- **Phím tắt:** gõ mã ở bất kỳ đâu để mở trang mã, phím đổi khung thời gian, mở form đặt lệnh.
- **Tùy chỉnh bảng giá:** ẩn/hiện, sắp xếp cột; lưu theo tài khoản.
- **PWA:** cài như ứng dụng; dùng chung service worker với Web Push (F-13).
- **Hướng dẫn người mới:** tour lần đầu + trang giải thích luật (T+2, biên độ, bước giá, ATO/ATC, ký quỹ phái sinh), liên kết tới BR tương ứng.

| Mã | Luật |
|---|---|
| BR-145 | PWA **không** hỗ trợ đặt lệnh khi offline; mất kết nối thì hiển thị trạng thái như F-02. |

### 17.10 F-29 — Tin tức tài chính tổng hợp

- Trang `/news`: dòng tin mới nhất từ các báo tài chính trong nước, lọc theo nguồn, theo mã, theo watchlist.
- Mỗi tin: tiêu đề, tóm tắt ngắn do nguồn cung cấp, tên nguồn, thời gian, các mã được nhắc, **liên kết mở bài gốc ở tab mới**.
- Khối "Tin liên quan" trên trang chi tiết mã (F-03) và trên trang chủ (F-22).

| Mã | Luật |
|---|---|
| BR-150 | Chỉ lấy từ nguồn có **RSS công khai** và điều khoản cho phép dẫn lại tiêu đề ⚠. Danh sách nguồn nằm trong cấu hình, admin bật/tắt được (F-19). Không cào HTML, không sao chép toàn văn. |
| BR-151 | Cập nhật mỗi **15 phút**; trùng tin (cùng URL gốc hoặc cùng tiêu đề trong 24 giờ) chỉ giữ một bản. |
| BR-152 | Giữ tin **90 ngày**, sau đó xóa. |
| BR-153 | Gắn mã tự động: một mã được gắn khi xuất hiện dạng chữ in hoa đứng riêng trong tiêu đề/tóm tắt và có trong `instruments`. Có danh sách loại trừ cho các mã trùng từ thông dụng (cấu hình). Gắn sai thì admin gỡ. |
| BR-154 | Tin chỉ để tham khảo; không tạo cảnh báo hay tín hiệu giao dịch từ tin. |

**Tin theo khu vực (bổ sung 2026-12-06).** Tin chia thành bốn khu vực `vn` · `us` · `eu` · `jp`, chuẩn bị cho thị trường quốc tế (F-31, đề xuất, spec riêng). `/news` có tab theo khu vực. Trang chủ (F-22) chỉ hiện tin `vn`. Widget tin trên dashboard (F-16) có thiết lập khu vực. Khu vực quốc tế bật từ 2026-12-20, sau khi chủ dự án duyệt sáu nguồn (BR-166). Nguồn giá quốc tế cho F-31: `docs/superpowers/notes/international-market-sources.md`.

| Mã | Luật |
|---|---|
| BR-160 | Khu vực của tin = khu vực của **nguồn**, không xét nội dung. Mỗi nguồn có đúng một khu vực. |
| BR-161 | Tin quốc tế gắn mã quốc tế khi chứa một **tên gọi đang bật** trong bảng tên gọi (khớp nguyên từ, không phân biệt hoa thường) hoặc mẫu `SÀN: MÃ` (ví dụ `NASDAQ: AAPL`) có trong `instruments`. Bảng tên gọi chỉ gồm mã thuộc rổ chỉ số F-31; tên trùng từ thông dụng phải tắt. Tin quốc tế không gắn mã VN; tin VN không gắn mã quốc tế. Gắn sai thì admin gỡ. |
| BR-162 | Tiêu đề và tóm tắt giữ **nguyên ngôn ngữ nguồn**, không dịch máy, có nhãn ngôn ngữ (ví dụ `EN`). Giao diện vẫn chỉ tiếng Việt: đây là ngoại lệ có kiểm soát của non-goal "đa ngôn ngữ" (§0), chỉ cho nội dung tin. |
| BR-163 | Dashboard và trang tổng quan của một thị trường chỉ hiện tin thuộc khu vực của thị trường đó; không trộn khu vực. |
| BR-164 | Tab khu vực trên `/news` chỉ hiện khi khu vực có ≥ 1 nguồn đang bật và ≥ 1 tin trong 7 ngày gần nhất. |
| BR-165 | Trước khi có F-31, tin quốc tế không gắn mã; khi gắn mã được bật, tin cũ không gắn lại. |
| BR-166 | Một khu vực chỉ bật khi có ≥ 2 nguồn qua kiểm tra điều khoản (BR-150). Nguồn lỗi ≥ 4 lần liên tiếp thì bắn cảnh báo vận hành; nguồn lỗi không chặn nguồn khác. Lọc trùng BR-151 tính trong từng khu vực. |

### 17.11 F-30 — Blog

- Trang `/blog`: danh sách bài theo chuyên mục: **Hướng dẫn sử dụng**, **Kiến thức đầu tư** (dùng chung với trang giải thích luật F-28), **Nhận định thị trường** (mục đích học tập), **Cập nhật sản phẩm**.
- Mỗi bài: tiêu đề, ảnh bìa, tác giả, ngày đăng, chuyên mục, mã liên quan, nội dung. Bài gắn mã hiện ở trang chi tiết mã.
- Admin soạn bài bằng Markdown, có xem trước; trạng thái nháp → lên lịch → đã đăng → ẩn.

| Mã | Luật |
|---|---|
| BR-155 | Bài GemTrade (4 chuyên mục) chỉ do **admin** viết và đăng, không có bình luận hay lượt thích. Người dùng viết ở mục **Cộng đồng** riêng (BR-207…214; chủ dự án đổi quyết định ngày 2026-12-20). |
| BR-156 | Bài lên lịch tự đăng đúng giờ; sửa bài đã đăng ghi lại ngày cập nhật. |
| BR-157 | Ảnh tải lên ≤ 2 MB/ảnh, chỉ định dạng JPEG/PNG/WebP. |
| BR-158 | Bài chuyên mục Nhận định thị trường luôn có cảnh báo: *"Nội dung mang tính học tập, không phải khuyến nghị đầu tư."* (cùng tinh thần BR-07, BR-106). |
| BR-159 | Trang chủ, `/news`, `/blog` và từng bài có tiêu đề, mô tả, ảnh chia sẻ, và có thể truy cập không cần đăng nhập. |
| BR-207 | Người dùng đã xác thực email và không bị chặn viết bài Cộng đồng trong hai chuyên mục Kiến thức đầu tư và Nhận định thị trường. Bài đăng công khai ngay. Tối đa **3 bài đăng mới** và **20 ảnh** mỗi ngày (giờ Việt Nam); đăng lại bài cũ không tính. |
| BR-208 | Mọi bài Cộng đồng có nhãn "Cộng đồng" và cảnh báo BR-158, tách khỏi bài GemTrade ở danh sách, trang mã và trang chủ. Chỉ biệt danh của tác giả được hiển thị. |
| BR-209 | Mỗi người thích một bài một lần, không tự thích bài của mình. Mục "Nổi bật" xếp theo lượt thích trong 7 ngày. |
| BR-210 | Bình luận là chữ thuần 1–1.000 ký tự, trả lời một cấp, tối đa 30 bình luận/ngày. Người viết sửa được trong 15 phút và xóa bất cứ lúc nào; tác giả bài xóa được bình luận dưới bài của mình. |
| BR-211 | Mỗi người báo cáo một bài hoặc bình luận một lần, kèm lý do (spam, khuyến nghị mua bán, xúc phạm, khác). Đủ **5 báo cáo** chưa xử lý thì nội dung tự ẩn chờ admin. |
| BR-212 | Admin gỡ (bắt buộc có lý do), khôi phục, chặn và bỏ chặn người viết. Chặn áp dụng cho bài viết và bình luận, không ảnh hưởng đăng nhập hay giao dịch. Tác giả không đăng lại được bài đã bị ẩn hoặc gỡ. |
| BR-213 | Thông báo blog (bài bị ẩn, gỡ, khôi phục; bình luận mới; trả lời) chỉ hiện trong ứng dụng, gộp mỗi bài một thông báo chưa đọc, không báo cho chính người thao tác. |
| BR-214 | Xóa tài khoản ẩn ngay bài, bình luận và lượt thích; sau 7 ngày (BR-05) bài bị xóa hẳn và nội dung bình luận bị xóa trắng. Bình luận đã xóa còn trả lời thì hiện "Bình luận đã xóa". |

### 17.12 Quyết định (2026-11-30)

1. **Nhận F-20…F-30 vào lộ trình hiện tại.** Khi trễ, **F-26 lệnh điều kiện** được cắt ngay sau F-18 (§14).
2. **Chấp nhận ngoại lệ BR-34** cho lệnh điều kiện (BR-136): lệnh nằm chờ qua đêm, chỉ kích hoạt trong phiên liên tục.
3. **F-23, F-25:** spike nguồn khi bắt đầu làm (đầu P7). Nguồn không có dữ liệu thì bỏ chức năng.
4. **Trang chủ cho khách** thay bằng tổng quan thị trường (F-22), kèm hai mục mới là **tin tức (F-29)** và **blog (F-30)**.

**Thứ tự làm trong phase:** P5: F-26 → F-24 → F-28 (PWA). P6: F-21 → F-20 → F-22 → F-29 → F-27. P7: F-30 → spike rồi F-23 / F-25. P8: phần còn lại của F-28.

**Không làm** (giữ non-goals §0): mạng xã hội (theo dõi, kết bạn, nhắn tin), ngôn ngữ viết chỉ báo riêng (kiểu Pine Script), AI dự báo/khuyến nghị, sao chép toàn văn tin tức, đa ngôn ngữ.

---

## 18. F-31 — Thị trường quốc tế và giao dịch giả lập quốc tế (duyệt 2026-12-06)

**Mục đích:** cho người dùng giao dịch giả lập cổ phiếu Mỹ, châu Âu (XETRA, LSE, Euronext Paris) và Nhật (TSE) để học cách các thị trường lớn vận hành (tiền tệ, giờ phiên, lô, thanh toán khác nhau), và thi đấu theo từng thị trường. Vẫn chỉ dùng nguồn miễn phí (D1), nên phần lớn giá quốc tế bị **trễ**; sản phẩm luôn ghi rõ điều đó.

**Phạm vi bản đầu:** bảng giá, biểu đồ, lệnh LO và lệnh thị trường, tài khoản quốc tế nhiều ví và đổi tiền, watchlist, chỉ báo, dashboard hiệu suất, chia tách cổ phiếu và cổ tức tiền, thi đấu theo thị trường. **Chưa làm cho mã quốc tế:** cảnh báo (F-11), screener (F-14/15), backtest (F-17), lệnh điều kiện (F-26), giao dịch ngoài giờ, bán khống, margin, cổ phiếu lẻ, quyền chọn, ETF quốc tế, crypto, thuế khấu trừ cổ tức, chuyển tiền giữa tài khoản VN và quốc tế.

**Điều cấm:** khớp lệnh hoặc đổi tiền bằng giá người dùng đã thấy trước lúc đặt (khai thác độ trễ); hiển thị giá trễ mà không ghi rõ; làm hỏng dữ liệu hoặc luật thị trường VN.

**Quyết định thiết kế (2026-12-06):** mã quốc tế giữ `symbol` làm khóa và có hậu tố sàn kiểu Yahoo (không đổi khóa `instruments`, không tách module); một tài khoản quốc tế nhiều ví, người dùng tự đổi tiền; Mỹ có rổ realtime ≤ 30 mã, còn lại trễ 15 phút. Nguồn giá: `docs/superpowers/notes/international-market-sources.md`.

### 18.1 Thị trường, mã và rổ

| Thị trường (`market`) | Sàn | Hậu tố mã | Tiền | Rổ mã ban đầu | Chỉ số chuẩn |
|---|---|---|---|---|---|
| `us` | NYSE, NASDAQ | `.US` | USD | S&P 500 ∪ Nasdaq-100 (khoảng 520) | S&P 500 |
| `xetra` | XETRA | `.DE` | EUR | DAX 40 | DAX |
| `lse` | LSE | `.L` | GBP | FTSE 100 | FTSE 100 |
| `paris` | Euronext Paris | `.PA` | EUR | CAC 40 | CAC 40 |
| `tse` | Tokyo | `.T` | JPY | Nikkei 225 | Nikkei 225 |

Khu vực tin F-29: `us` → `us`; `xetra`, `lse`, `paris` → `eu`; `tse` → `jp`.

| Mã | Luật |
|---|---|
| BR-170 | Mã quốc tế = mã gốc + hậu tố sàn ở bảng trên (ví dụ `AAPL.US`, `SAP.DE`, `VOD.L`, `MC.PA`, `7203.T`). Mã VN giữ nguyên nên hai nhóm không bao giờ trùng. Giao diện hiển thị mã gốc kèm nhãn sàn (`AAPL · NASDAQ`); ô tìm mã nhận cả hai dạng. |
| BR-171 | Rổ mã nằm trong cấu hình, admin sửa được. Mã rời rổ: **không nhận lệnh mua mới**, vẫn bán được và vẫn được định giá khi còn người giữ. Mã ngừng giao dịch hoặc hủy niêm yết: xử lý như BR-50. |
| BR-172 | Mỗi mã có `market`, `currency` và `price_scale` riêng. Giá LSE được nguồn báo bằng **pence (GBX)**; hệ thống lưu và hiển thị giá theo pence, quy ra GBP (÷ 100) khi tính tiền. Mã LSE niêm yết bằng đồng tiền khác (`CPG.L`, `IHG.L` bằng USD; `MTLN.L` bằng EUR) lưu giá theo cent và đặt lệnh bằng ví của đồng tiền đó. |

`instruments` cần thêm cột `market` và `currency`, mở rộng `exchange` và `kind` cho các sàn mới. Mã VN mặc định `market = 'vn'`, `currency = 'VND'`.

### 18.2 Nguồn giá và độ tươi

| Thị trường | Mã realtime | Mã trễ | Nến nhỏ nhất dùng để khớp |
|---|---|---|---|
| `us` | **Rổ realtime** ≤ 30 mã, Alpaca WebSocket (IEX) | Các mã còn lại, khoảng 15 phút (Alpaca REST hoặc Yahoo) | 1 phút (realtime) / 15 phút (trễ) |
| `xetra`, `lse`, `paris`, `tse` | — | Tất cả, Yahoo, trễ khoảng 15–20 phút | 15 phút |

| Mã | Luật |
|---|---|
| BR-173 | **Rổ realtime Mỹ** gồm tối đa 30 mã (mặc định: 30 mã vốn hóa lớn nhất của S&P 500 ⚠), admin chỉnh được. Không đổi mã trong phiên. |
| BR-174 | Mỗi giá hiển thị kèm **trạng thái độ tươi**: "Realtime" hoặc "Trễ ~N phút · giá lúc HH:mm (giờ sàn)". Không có trạng thái thì không hiển thị giá. |
| BR-175 | Mã trễ cập nhật mỗi **15 phút** trong phiên (chu kỳ nằm trong cấu hình). Hai lần cập nhật liên tiếp thất bại thì mã chuyển sang trạng thái "mất dữ liệu" và lệnh của mã đó tạm dừng khớp. |
| BR-176 | **Chế độ suy giảm:** nguồn của một thị trường mất **≥ 30 phút** trong phiên thì thị trường đó **ngừng nhận lệnh mới**. Lệnh đang chờ được giữ lại; khi nguồn trở lại (hoặc ở batch cuối ngày), hệ thống lấy bù các nến 15 phút bị thiếu rồi khớp theo BR-182…187 như bình thường. Không lấy bù được thì lệnh hết hiệu lực. Hệ thống ghi event, báo cho người dùng có lệnh chờ và cảnh báo vận hành (cùng kênh với `sys:source_switch`). *(Thay cho "khớp theo nến ngày" bàn trước đó: nến ngày bắt đầu từ giờ mở cửa nên không bao giờ thỏa BR-182 với lệnh đặt trong phiên.)* |

Lịch sử nến ngày lấy từ Yahoo, 5 năm gần nhất ⚠. Nến quốc tế lưu **giá gốc** kèm sự kiện chia tách; biểu đồ và chỉ báo dùng giá điều chỉnh suy ra từ giá gốc (cùng tinh thần BR-21). Khớp lệnh và định giá vị thế dùng giá gốc *(quyết định của người viết)*. Nến trong ngày chỉ lưu từ lúc F-31 chạy. Bảng nến dùng chung với VN, phân biệt nhờ hậu tố mã.

### 18.3 Phiên và lịch

| Thị trường | Giờ phiên (giờ sàn) ⚠ | Ghi chú |
|---|---|---|
| `us` | 09:30–16:00 ET | Không có pre/after-hours |
| `xetra` | 09:00–17:30 CET | Bỏ đấu giá mở/đóng cửa, coi là phiên liên tục |
| `lse` | 08:00–16:30 UK | Như trên |
| `paris` | 09:00–17:30 CET | Như trên |
| `tse` | 09:00–11:30, 12:30–15:30 JST | Nghỉ trưa |

| Mã | Luật |
|---|---|
| BR-177 | Giờ phiên lưu theo **múi giờ của sàn** (theo IANA, tự xử lý giờ mùa hè). Lịch nghỉ lấy từ thư viện lịch sàn mã nguồn mở (ví dụ `exchange_calendars` ⚠), lưu vào `trading_calendar` có cột `market`. |
| BR-178 | Chỉ nhận lệnh trong giờ phiên của sàn tương ứng (như BR-34). Lệnh có hiệu lực trong ngày; hết phiên chưa khớp thì hết hiệu lực. |

### 18.4 Luật giao dịch theo thị trường

| Thông số ⚠ | `us` | `xetra` | `lse` | `paris` | `tse` |
|---|---|---|---|---|---|
| Lô | 1 | 1 | 1 | 1 | 100 |
| Bước giá | 0,01 USD (giá ≥ 1), 0,0001 (giá < 1) | 0,01 EUR (đơn giản hóa bảng ESMA) | 0,01 pence (đơn giản hóa) | 0,01 EUR (đơn giản hóa) | Theo bảng bước giá TSE |
| Biên độ ngày | Không | Không | Không | Không | Theo bảng biên độ TSE (theo giá tham chiếu) |
| Thanh toán | T+1 | T+2 | T+2 | T+2 | T+2 |
| Phí giao dịch | 0 | 0,1% | 0,1% | 0,1% | 0,1% |
| Thuế khi mua | — | — | Stamp duty 0,5% | FTT 0,4% (mã thuộc diện) | — |
| Phí khi bán | Phí SEC (theo tỷ lệ công bố) | — | — | — | — |

| Mã | Luật |
|---|---|
| BR-179 | Bộ luật của mỗi thị trường là một **rule set** có ngày hiệu lực, như luật VN (F-19). Bước giá châu Âu được đơn giản hóa và ghi rõ là giới hạn của giả lập. |
| BR-180 | Không bán quá số khả dụng; không bán khống, không margin (như BR-46). Chứng khoán mua về bán được từ phiên T+n của thị trường đó. Tiền bán được dùng ngay, giống tài khoản cơ sở VN (`base-policy.ts` ghi `cash.available` khi khớp bán). |
| BR-181 | Phong tỏa khi đặt lệnh như BR-37, trên **ví của đồng tiền sàn**. Lệnh thị trường mua phong tỏa theo giá tham chiếu × (1 + 5%) ⚠ với thị trường không có trần (`us`, châu Âu), theo giá trần với `tse`. |

### 18.5 Khớp lệnh

Loại lệnh: **LO** và **lệnh thị trường** (MKT). Không có ATO, ATC hay lệnh điều kiện.

| Mã | Luật |
|---|---|
| BR-182 | **Không khớp bằng giá đã biết.** Một lệnh chỉ được khớp với nến có **thời điểm bắt đầu ≥ thời điểm đặt lệnh**: nến 1 phút với mã realtime, nến 15 phút với mã trễ. |
| BR-183 | **LO mua** khớp khi giá thấp nhất của nến ≤ giá đặt; **LO bán** khi giá cao nhất ≥ giá đặt. Giá khớp = giá đặt (như BR-40). |
| BR-184 | **Lệnh thị trường** khớp ở **giá mở cửa của nến đầu tiên đủ điều kiện BR-182** ± trượt giá 0,1% (bất lợi cho người đặt). Với `tse` không vượt trần/sàn. |
| BR-185 | Khối lượng khớp mỗi nến ≤ **10%** khối lượng của nến (như BR-43). Với nến IEX của mã Mỹ realtime, khối lượng được nhân **hệ số bù IEX** (cấu hình, ước theo tỷ trọng khối lượng của IEX ⚠), vì IEX chỉ là một phần nhỏ của thị trường. |
| BR-186 | `tse`: nến có giá cao nhất = giá trần thì lệnh mua tại giá trần không khớp; nến có giá thấp nhất = giá sàn thì lệnh bán tại giá sàn không khớp (không biết được hàng đợi). |
| BR-187 | Nến không có khối lượng thì không khớp (như BR-44). Lệnh đặt quá gần cuối phiên, không còn nến đủ điều kiện, thì hết hiệu lực. |

Ví dụ: lúc 10:07 (giờ sàn), người dùng đặt LO mua `SAP.DE`. Giá đang hiển thị là giá 09:50 vì trễ. Nến đầu tiên được xét là nến 10:15–10:30, về hệ thống khoảng 10:45–10:50. Nến 10:00–10:15 bị bỏ qua dù kết thúc sau lúc đặt lệnh, vì nó bắt đầu trước lúc đặt lệnh.

### 18.6 Tài khoản quốc tế và đổi tiền

| Mã | Luật |
|---|---|
| BR-188 | Mỗi người dùng có thêm **1 tài khoản quốc tế**, độc lập với hai tài khoản VN (BR-30), không chuyển tiền qua lại. Tài khoản có 4 ví: **USD, EUR, GBP, JPY**. Lúc mở, ví USD có **100.000 USD** ⚠ (cấu hình), các ví khác bằng 0. |
| BR-189 | Người dùng **tự đổi tiền** giữa các ví theo tỷ giá Yahoo (EURUSD, GBPUSD, USDJPY và tỷ giá chéo suy ra từ USD), chịu chênh lệch **0,1%** ⚠ bất lợi cho người đổi. Để giữ điều cấm "không khai thác độ trễ", lệnh đổi **phong tỏa tiền ngay** và **thực hiện ở lần cập nhật tỷ giá kế tiếp** sau lúc đặt (cùng nguyên tắc BR-182). Không có tỷ giá mới trong 60 phút (ví dụ cuối tuần) thì lệnh đổi bị hủy và giải tỏa. Người dùng hủy được lệnh đổi đang chờ. |
| BR-190 | Đặt lệnh trên sàn nào thì dùng ví của đồng tiền sàn đó. Không đủ tiền thì từ chối; **không tự quy đổi**. |
| BR-191 | Tiền lưu bằng **đơn vị nhỏ nhất** của từng đồng tiền: cent (USD, EUR), pence (GBP), yen (JPY). Sổ cái dùng `unit` riêng cho từng ví (ví dụ `cash.USD`). |
| BR-192 | **NAV tài khoản quốc tế** = tổng (tiền các ví + giá trị vị thế theo giá mới nhất), quy về **USD** theo tỷ giá mới nhất. Lãi/lỗ từng vị thế tính bằng đồng tiền của sàn. |
| BR-193 | Reset như BR-31: tối đa 1 lần/7 ngày, về 100.000 USD, mở giai đoạn mới. |

### 18.7 Sự kiện doanh nghiệp

| Mã | Luật |
|---|---|
| BR-194 | **Chia tách / gộp cổ phiếu** (nguồn: Yahoo ⚠): vào ngày hiệu lực, số lượng × tỷ lệ, giá vốn ÷ tỷ lệ. Phần lẻ trả bằng tiền theo giá đóng cửa trước ngày hiệu lực. Lệnh đang chờ của mã đó bị hủy. |
| BR-195 | **Cổ tức tiền:** người giữ cuối ngày trước ngày GDKHQ được cộng tiền vào ví của đồng tiền sàn, vào ngày thanh toán. Không có ngày thanh toán thì lấy GDKHQ + N ngày (cấu hình) ⚠. Không trừ thuế khấu trừ (đơn giản hóa). |

### 18.8 Watchlist, biểu đồ, chỉ báo

| Mã | Luật |
|---|---|
| BR-196 | Watchlist cho trộn mã VN và mã quốc tế; vẫn giữ giới hạn BR-10. Mỗi dòng hiện trạng thái độ tươi (BR-174) và giá theo đồng tiền của sàn. |
| BR-197 | Biểu đồ mã quốc tế: khung nhỏ nhất là 1 phút cho mã realtime, 15 phút cho mã trễ; nến ngày trở lên cho mọi mã. Chỉ báo F-05/F-06 tính trên các nến đó và giữ BR-24, BR-25. Trục thời gian theo giờ sàn, chú giải ghi múi giờ. |

### 18.9 Dashboard hiệu suất

- Widget và trang hiệu suất (F-16) có thêm tài khoản quốc tế: NAV (USD), lãi/lỗ ngày, phân bổ theo thị trường và theo đồng tiền.
- Biểu đồ so sánh: đường NAV (USD) với các chỉ số chuẩn ở §18.1, chuẩn hóa về 100. Người dùng chọn chỉ số so sánh.
- Định nghĩa TWR, drawdown giữ BR-90.

| Mã | Luật |
|---|---|
| BR-198 | Ngày chốt NAV quốc tế là **00:00 UTC** hằng ngày, sau khi các sàn trong ngày đã đóng cửa. Chỉ số chuẩn quy về USD khi so sánh với NAV USD (có ghi chú), hoặc giữ nguyên đồng tiền khi so sánh trong một thị trường. |

### 18.10 Thi đấu theo thị trường

| Mã | Luật |
|---|---|
| BR-199 | Mỗi mùa thi đấu (BR-91) gắn với **đúng một thị trường** ở §18.1. Tài khoản thi đấu chỉ có **một ví**, đồng tiền của thị trường đó, vốn do admin đặt. Không đổi tiền. Xếp hạng theo TWR bằng đồng tiền đó (BR-93). Bảng xếp hạng cập nhật sau giờ đóng cửa của thị trường đó (thay cho mốc 16:00 của BR-94). Mỗi thị trường có bảng xếp hạng riêng. Ngày bắt đầu, kết thúc và hạn đăng ký tính theo múi giờ của sàn. Mã niêm yết bằng đồng tiền khác (`CPG.L`, `IHG.L`, `MTLN.L`) không giao dịch được trong mùa. Bảng xếp hạng thường trực (BR-96) vẫn chỉ có tài khoản VN. |
| BR-201 | Số liệu thị trường và mã quốc tế lấy từ nến ngày mới nhất; trong phiên thì nến 15 phút trễ mới nhất trong ngày ghi đè. Ngoài phiên, trang ghi ngày của phiên đang hiển thị ("Chốt phiên dd/mm"). |
| BR-202 | Top mã của một thị trường quốc tế chỉ tính mã có giá trị giao dịch **≥ ngưỡng cấu hình của thị trường đó** (mặc định 1.000.000 USD/EUR/GBP, 100.000.000 JPY; chủ dự án duyệt 2026-12-20). |
| BR-204 | Trang tổng quan mã quốc tế chỉ hiển thị số liệu tính được từ giá và sự kiện doanh nghiệp đã lưu. Số liệu thiếu lịch sử hiển thị "—", không ước lượng. |
| BR-205 | Beta tính từ log-return ngày trong 1 năm so với chỉ số chuẩn của thị trường, cần ít nhất **200 phiên ghép cặp**; không đủ thì không hiển thị. |
| BR-206 | Mã chưa có giá nào được lưu hiển thị "Chưa có dữ liệu giá" và không được tính vào độ rộng, top mã và heatmap. |

### 18.11 Lộ trình và điều kiện dừng

**Điều khoản nguồn** (người dùng chốt 2026-12-06, giữ quyết định ngày 2026-11-23): điều khoản Yahoo cấm phân phối lại, Alpaca cần văn bản đồng ý trước khi hiển thị cho người khác. Chủ dự án **chấp nhận rủi ro điều khoản** như với nguồn VN (D1, đồ án phi thương mại): làm đủ 5 thị trường; **chỉ public web ở giai đoạn cuối**; ghi nguồn dữ liệu trên trang; demo chạy được trên replay từ bronze. Nếu nhà cung cấp yêu cầu gỡ, hoặc API bị chặn lâu dài, thị trường đó tạm dừng nhận lệnh (như BR-176) và F-31 lùi về các thị trường còn nguồn.

**Lộ trình**: F-31 làm **sau P8**, thành P9, chia ba phần:

| Phần | Nội dung |
|---|---|
| P9.0 | Spike §18.12 (chặn việc code) |
| P9.1 | Mỹ (rổ realtime + mã trễ), tài khoản quốc tế, ví, đổi tiền, watchlist, biểu đồ, chỉ báo, dashboard |
| P9.2 | XETRA, LSE, Euronext Paris, TSE |
| P9.3 | Thi đấu theo thị trường. **Bỏ nếu F-18 bị cắt.** |

**Thứ tự cắt:** F-31 bị cắt **trước tiên** khi thiếu thời gian, vì nằm ngoài phạm vi D3 ban đầu. Trong F-31 thì cắt P9.3, rồi đến P9.2.

### 18.12 Spike đầu F-31 (chặn việc code)

> Một phần đã có kết quả từ spike ngày 23/11 (điều khoản Yahoo, Alpaca, ECB; `yfinance`; `exchange_calendars`): xem `docs/superpowers/notes/international-market-sources.md`. Yahoo cấm phân phối lại; chủ dự án đã chấp nhận rủi ro này (§18.11), nên mục 1 của spike chỉ còn là ghi nhận, không chặn việc code.

1. Điều khoản hiển thị lại giá cho nhiều người dùng của Alpaca và Yahoo.
2. Yahoo: độ trễ thực tế của từng sàn, giới hạn tần suất với khoảng 400 mã mỗi 15 phút, dữ liệu chia tách và cổ tức, giá LSE theo GBX.
3. Hệ số bù IEX (BR-185) và danh sách rổ realtime (BR-173).
4. Thư viện lịch sàn (BR-177) và bảng bước giá, biên độ TSE.
