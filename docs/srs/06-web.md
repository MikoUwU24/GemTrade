# 06. Web (`apps/web`)

React 19 + Vite 7, TanStack Router/Query/Table/Virtual, Tailwind 4, shadcn (`src/components/ui/`, vendored), Lightweight Charts 5, `react-grid-layout` (MIT), Zod 4. SPA cùng origin với API qua proxy Vite (`vite.config.ts`: `/api`, `/ws`). Giao diện tiếng Việt, định danh tiếng Anh.

## 1. Khởi tạo và provider (`src/main.tsx`)

`StrictMode` > `ThemeProvider` > `ApiProvider` (`createApiClient`) > `QueryClientProvider` (`retry: shouldRetryRequest`) > `RealtimeProvider` > `ChartSurfaceProvider` (`createLightweightSurface`) > `RouterProvider`. Không có provider khác; client và store được tiêm qua context để test thay thế.

## 2. Route (`src/router.tsx`)

| Đường dẫn | Trang | Tham số tìm kiếm |
|---|---|---|
| `/` | `IndexRoute` (`src/IndexRoute.tsx`): giữ `IndexSkeleton` (`aria-busy="true"`, `aria-label="Đang tải"`) trong lúc `/auth/me` đang tải hoặc đang chuyển hướng người đã đăng nhập sang `/dashboard` (`replace: true`, Ruling 8) để không nháy `HomePage`; khách xem `HomePage` (bản đồ nhiệt, độ rộng thị trường, xếp hạng) | |
| `/market` | `HomePage` (tổng quan thị trường cho mọi người dùng, kể cả khi đã đăng nhập) | |
| `/dashboard` | `DashboardPage` (trong `RequireAuth`) | |
| `/board` | `BoardPage` | `group` (mặc định `VN30`, bị bỏ khỏi URL khi bằng mặc định) |
| `/screener` | `ScreenerPage` | `c` (chuỗi JSON điều kiện, mặc định rỗng), `sort` (mặc định `market_cap`), `dir` (mặc định `desc`), `limit` (mặc định `50`), `offset` (mặc định `0`); bỏ khỏi URL khi bằng `SCREENER_SEARCH_DEFAULTS` |
| `/symbol/$symbol` | `SymbolPage` | `tf` (`timeframeSchema`, mặc định `1D`), `ind` (chuỗi, mặc định rỗng) |
| `/trade` | `TradePage` (trong `RequireAuth`) | `symbol` (chuỗi tuỳ chọn; đổi mã cơ sở trong phiếu lệnh ghi lại `?symbol=` bằng `replace`) |
| `/login` | `LoginPage` | `next` |
| `/register` | `RegisterPage` | |
| `/verify-email` | `VerifyEmailPage` | `token` |
| `/forgot-password` | `ForgotPasswordPage` | |
| `/reset-password` | `ResetPasswordPage` | `token` |
| `/account` | `AccountPage` (trong `RequireAuth`) | |
| `/notifications` | `NotificationsPage` (trong `RequireAuth`) | |
| `/alerts` | `AlertsPage` (trong `RequireAuth`) | `symbol` (tuỳ chọn, điền sẵn khi bấm "Tạo cảnh báo" từ trang mã) |
| `/backtest` | `BacktestPage` (trong `RequireAuth`) | |
| `/backtest/$id` | `BacktestResultPage` (trong `RequireAuth`) | |

`AppLayout`: `AppHeader` (`Dashboard` → `/dashboard`, `Toàn cảnh` → `/market`, `Bảng giá` → `/board`, `Bộ lọc` → `/screener`, `Giao dịch` → `/trade`, `Cảnh báo` → `/alerts`, `Backtest` → `/backtest`, `SymbolSearch` ở mọi trang, `NotificationBell` cho người đã xác thực, `ThemeToggle`, `UserMenu`), `IndexStrip` (VNINDEX, VN30, HNXINDEX, UPCOMINDEX kèm sparkline 5m và `SessionBadge`); `VerifyEmailBanner` cho người chưa xác thực; `ToastProvider`.

### 2a. Giao diện sáng/tối (`src/theme/`, `src/styles.css`)

- Token màu ở `:root` và `.dark` (`styles.css`); năm màu trạng thái `ceil, up, ref, down, floor` và `buy, sell, warn` là token, không dùng màu Tailwind cố định ngoài `components/ui`. Chữ Archivo Variable tự host (OFL-1.1, có trong `license-exceptions.json`).
- `ThemeProvider` đọc `localStorage["gemtrade:theme"]`, không có thì theo `prefers-color-scheme`; script trong `index.html` đặt class `dark` trước lần vẽ đầu và phải khớp `theme.ts`. Đổi giao diện dùng View Transition lan từ nút bấm, tắt khi `prefers-reduced-motion`.
- `ChartSurface.setPalette` tô lại biểu đồ khi đổi giao diện (`readChartPalette` đọc token vì canvas không hiểu biến CSS).

### 2b. Thành phần thị trường (`src/market/`)

- `LimitRail`/`LimitScale`: vị trí giá giữa sàn và trần, mốc tham chiếu; ẩn khi mã không có biên độ ngày (chỉ số).
- `BreadthBar`: số mã trần/tăng/đứng/giảm/sàn, bấm để lọc; `Heatmap` (`layoutTreemap`, tối đa 60 mã, diện tích theo giá trị ước tính `px × vol`); `MoverList`; `DepthLadder` (3 bước giá).
- `useQuotesSnapshot` lấy mẫu kho mỗi 1 s cho các phép tổng hợp; mã ngoài kênh realtime được làm mới mỗi 15 s qua `useBoardRows` (`SNAPSHOT_REFRESH_MS`). `useSeedQuotes` tải quote ban đầu qua `/quotes?symbols=`.

## 3. Lấy dữ liệu

- `ApiClient` (`src/api/client.ts`): tiền tố `/api/v1`, `credentials: "same-origin"`, thân JSON; `send(method, path, {body, headers})` trả `undefined` cho 204; `sendBlob(method, path, {body, headers})` trả `DownloadResult` (`{blob, filename}` đọc từ `content-disposition`, dùng cho xuất CSV); `getBars`, `searchInstruments` parse bằng schema contracts. Phản hồi lỗi parse bằng `problemSchema` thành `ApiError {status, code, detail}`, không phải problem thì `INTERNAL`.
- Chính sách retry (`retry-policy.ts`): lỗi 4xx là cuối cùng; lỗi mạng/5xx thử thêm tối đa `MAX_RETRIES = 2`.
- Khoá truy vấn: `["me"]` (60 s), `["watchlists"]`, `["sessions"]`, `["quotes", group]`, `["session"]`, `["bars", symbol, tf, limit]`, `["instrument-detail", symbol]`, `["instrument", symbol]`, `["instruments", query]`, `["screener", "fields"]`, `["screener", "presets"]`, `["screener", "run", query]`, `["saved-screens"]`, `["dashboard-layout"]`, `["performance", account, range, benchmark]`, `["backtests"]`, `["backtests", "detail", id]`. `USER_DATA_QUERY_KEYS` (`src/auth/use-me.ts`) gồm `["watchlists"]`, `["sessions"]`, `["trading"]`, `["notifications"]`, `["notification-settings"]`, `["alerts"]`, `["saved-screens"]`, `["dashboard-layout"]`, `["performance"]`, `["backtests"]` — toàn bộ bị xoá khi `refreshIdentity` chạy (đăng nhập/đăng xuất/xoá tài khoản).
- `useBars`: khi chỉ `limit` đổi (cùng mã và `tf`) giữ dữ liệu cũ (`keepPreviousData`), đổi mã hoặc `tf` thì không.
- `SymbolSearch` (`src/search/`): debounce 200 ms (`useDebounced`), giới hạn 10 kết quả, phím điều hướng, phím `/` để vào ô tìm (`useSlashFocus`); chọn thì sang `/symbol/{mã}`.

## 4. Kho realtime (`src/realtime/`)

| Thành phần | Hành vi |
|---|---|
| `RealtimeProvider` | Tự tạo `WsClient` trong `useEffect` (tránh nhân đôi dưới StrictMode) tới `ws(s)://{host}/ws?v=1` khi không truyền `client`/`store` |
| `ws-client.ts` (`createWsClient`) | Đếm tham chiếu theo kênh; gộp thành **diff** `sub`/`unsub` trong `FLUSH_INTERVAL_MS = 200` (chỉ gửi kênh thay đổi so với trạng thái đã gửi), cắt khúc ≤ 200 kênh, ngân sách **10 lệnh/s** (token bucket burst 10; hết token thì hoãn sang lần flush sau). Tập kênh client nghĩ server đang giữ luôn là **tập cha** của tập server giữ thật. `err rate_limited`: mọi kênh trong các lệnh gửi 2 s gần nhất được giữ lại và đánh dấu "chưa chắc"; lần flush sau (backoff 250 ms nhân đôi tới 5 s) gửi lại `sub` nếu còn cần, `unsub` nếu không (cả hai idempotent). `err too_many_channels`: như trên, rồi gửi `unsub` thật cho 20 kênh `q:` đăng ký sớm nhất (theo lần chuyển 0→1 gần nhất; cửa sổ bảng giá đăng ký lại mỗi lần cuộn nên thường là mới nhất) để giải phóng slot trên server; kênh bị bỏ được bỏ đánh dấu khi component nhả nó hoặc khi nối lại, ngân sách kênh vẫn là `hello.limits.max_ch`; `user:`, `idx:`, `bar:` không bị bỏ; `ping` mỗi `PING_INTERVAL_MS = 25_000`; mở lại thì `sub` lại mọi kênh đang giữ và gọi `onReconnect` (từ lần nối thứ hai); `reconnect()` chủ động; `onEvent(kind, cb)` cho khung `evt` |
| `reconnect-delay.ts` | `min(30.000, 1.000·2^lần)` ms, jitter ±30%. `ws-client.ts` chỉ đặt lại `lần = 0` khi đã nhận `hello` **và** socket mở liên tục `STABLE_CONNECTION_MS = 5000`; server đóng ngay sau nâng cấp (`1011`, `1008`) thì độ trễ tiếp tục tăng |
| `market-store.ts` (`createMarketStore`) | Kho ngoài React: `seedQuotes`, `applySnap`, `applyQ` (gộp hàng `[sym,px,chg,chgPct,vol]` vào quote cũ, cập nhật `high/low/open`), `applyBar`, `applySession`; phiên mặc định `CLOSED`. Giữ tối đa `MAX_CLOSED_BARS = 400` nến 1m đã đóng mỗi mã; nến coi là đã đóng khi `closed: true` hoặc khi khung của bucket mới hơn tới (`use-live-bar.ts`). Người nghe tách theo mã nên cập nhật một mã chỉ render lại ô của mã đó; `applyQ` chỉ ghi `lastFrameTs`, không kích người nghe phiên |
| Hook | `useQuote(symbol, {subscribe})` (kênh `idx:` cho `VNINDEX, VN30, HNXINDEX, UPCOMINDEX`, còn lại `q:`), `useLiveBar(symbol, enabled)` (`bar:{sym}:1m`), `useSession()` — đều `useSyncExternalStore` |

## 5. Bảng giá `/board` (`src/pages/board/`)

- `BoardPage`: các tab lọc `VN30, HOSE, HNX, UPCOM, FUT ("Phái sinh"), CW ("Chứng quyền")` (`STATIC_FILTER_OPTIONS`), thêm `watchlist:{id}` cho mỗi watchlist khi đã xác thực; `BreadthBar` lọc theo trạng thái; bấm dòng mở `BoardPeek` (xem nhanh); bấm tiêu đề Mã, Khớp, +/−, %, Tổng KL để sắp xếp (`board-sort.ts`, ba nhịp); `SessionBadge` ở `IndexStrip` hiển thị pha, ẩn độ trễ khi đóng cửa (`SessionBadge`: ATO, Liên tục, Nghỉ trưa, ATC, Đóng cửa) và "trễ x s" khi `delayMs > 0`.
- `use-watchlists.ts`: sự kiện `watchlist_changed` cũng làm mới các hàng `/board` của nhóm `watchlist:`. `useBoardRows(group)`: `GET /quotes?group=` và `GET /session`, rồi `store.seedQuotes` và `applySession`; `priceScales` cho từng mã (mặc định 0).
- `BoardTable`: ảo hoá bằng `@tanstack/react-virtual` (`ROW_HEIGHT = 36`, `OVERSCAN = 10`) với hàng đệm trên/dưới; chỉ đăng ký kênh cho cửa sổ nhìn thấy ± `DEFAULT_BUFFER = 20` dòng (`visibleWindow`); cột: Mã, Trần, Sàn, TC, Khớp, +/−, %, Tổng KL, Mua 3..1, Bán 1..3, Cao, Thấp.
- Màu (`price-color.ts`, `priceColor`): `ceil` tím, `floor` xanh lơ, `ref` vàng, `up` xanh lá, `down` đỏ; `QuoteCell` nháy `flash-up`/`flash-down` một khung hình khi giá đổi (bỏ qua khi giá trước hoặc sau bằng 0).
- Định dạng số vi-VN: `formatNumber` (tối đa 2 số lẻ), `createPriceFormatter(priceScale)` (đúng `priceScale` số lẻ) ở `src/lib/format-number.ts`.

## 6. Trang mã và biểu đồ (`src/pages/symbol/`, `src/chart/`, `src/chart-data/`)

- URL là nguồn sự thật cho mã, khung giờ và chỉ báo (`useSymbolRoute`). `ind` là danh sách phân cách dấu phẩy, mỗi mục `id:giá_trị:...` theo thứ tự tham số của catalog (`parseInd`/`formatInd`); mục sai bị bỏ riêng lẻ; tối đa 5 đường SMA (`MAX_SMA_LINES`), các chỉ báo khác tối đa 1.
- `barsLimit`: `1000 + warm-up lớn nhất`, trần 5000. Chỉ báo tính phía client bằng `@gemtrade/indicators-ts` (`computeOverlay`), cho 8 chỉ báo; ô trong warm-up ẩn (BR-25). Khung `pane`: giá, khối lượng, hoặc ngăn riêng.
- `TimeframeToggle`: `1m, 5m, 15m, 1h, 1D, 1W, 1M`. `chart-time.ts` đổi `time` chuỗi chữ số (epoch ms) thành `UTCTimestamp` giây cộng `VN_OFFSET_SECONDS = 25_200` (UTC+7) để trục hiển thị giờ VN, và ngược lại ở crosshair; `lightweight-surface.ts` bật `timeVisible` (không `secondsVisible`) khi dữ liệu là intraday (`isIntradayTime`).
- **Nến đang hình thành trực tiếp** (`use-live-candles.ts`, BR-23): mọi khung giờ đều nghe `bar:{liveSymbol}:1m` (đăng ký không phụ thuộc `tf`). **Khung 1m**: `mergeLiveBar` ghép khung `bar:{sym}:1m` vào nến cuối (cùng `start` thì thay, mới hơn thì thêm, cũ hơn bỏ); nến đóng không bị mất giữa lúc tải REST và khung live (`closedBarsToCandles`, `mergeGapFillCandles`): store giữ ≤ 400 nến đóng, `closed` suy ra khi gặp bucket mới hơn, và khung tới trước REST vẫn được giữ; khi `onReconnect` (và một lần cho mỗi cặp mã + nến REST cuối ở lần tải đầu) lấp khoảng trống bằng `GET /bars?tf=1m&from=<start nến cuối>&limit=500` (`GAP_FILL_LIMIT`, `gapFillFrom`, `mergeGapFillCandles`).
- **Khung 5m/15m/1h/1D/1W/1M** (`use-live-bucket.ts`, `live-bucket.ts`): bucket chứa nến 1m live mới nhất được dựng lại từ nến 1m, không gộp đè lên nến REST (tránh đếm khối lượng hai lần): khi có khung live đầu tiên, tải `GET /bars?tf=1m&from=<0h ngày VN của nến live>&limit=1440` (`MINUTES_PER_DAY`), với 1W/1M thêm `GET /bars?tf=1D&from=<đầu tuần/tháng>&to=<hôm trước>&limit=31` (`priorDaysRange`); hợp với ≤ 400 nến đóng trong store và khung live (theo `start`), bỏ nến 1m sau phút live (replay một ngày đã có trong DB), rồi `aggregateCandles`: open = nến đầu, high/low = max/min, close = nến cuối, volume = tổng. Khoá bucket (`bucketKey`) khớp `/bars`: 5m/15m/1h = epoch ms của `time_bucket` theo UTC (UTC+7 tròn giờ nên trùng giờ VN, 11:30 nghỉ trưa, 13:00 và 14:45 ATC rơi đúng biên), 1D = ngày VN `YYYY-MM-DD`, 1W = thứ Hai ISO, 1M = ngày 1. Cùng khoá nến REST cuối thì thay, mới hơn thì thêm (sang bucket mới), cũ hơn thì bỏ (`foldLiveBucket`). Chưa tải xong (hoặc tải lỗi) thì hiện nguyên REST. Tải lại khi đổi ngày VN và mỗi `onReconnect`. `indicatorCandles` chỉ gộp nến 1m đã đóng.
- `InstrumentInfo` (BR-22): với CW hiện nhà phát hành, mã cơ sở (liên kết), tỷ lệ chuyển đổi, giá thực hiện, ngày đáo hạn/giao dịch cuối và nhãn `ITM`/`ATM`/`OTM` theo giá mã cơ sở trực tiếp (`cwMoneyness`: so sánh `px` với `exercisePrice`); với hợp đồng tương lai hiện chỉ số cơ sở, tháng hợp đồng, ngày cuối, hệ số nhân và basis = giá HĐ − `idx:VN30`, làm tròn 1 số lẻ (`futuresBasis`, chỉ số scale 2).
- `useInstrument`: `GET /instruments/{symbol}`; dự phòng `GET /instruments?q=` khi chi tiết chưa có (đặt `liveSymbol = symbol`). Đăng ký `q:`/`bar:` dùng `liveSymbol` (nên `VN30F1M` nhận quote và nến của hợp đồng thật) và chờ tải xong chi tiết mới đăng ký.
- Lỗi: `INSTRUMENT_NOT_FOUND` hiện "Không tìm thấy mã"; lỗi tải nền giữ nến đang hiện kèm thông báo "đang hiển thị dữ liệu cũ".

## 6a. Giao dịch `/trade` (`src/trading/`)

- Dữ liệu: `trading-api.ts` (phản hồi parse bằng schema `@gemtrade/contracts`), hook `use-trading.ts`: `useAccounts`, `useAccountDetail`, `useOrders`, `useTradingInfo`, `usePlaceOrder`, `useCancelOrder`, `useResetAccount`, `useOrderEvents(userId)` (kênh `user:{id}`, sự kiện `order_changed` và reconnect làm mới tài khoản, chi tiết tài khoản và sổ lệnh). `useTradingInfo` làm mới `["trading","info"]` khi phiên trong `market-store` đổi (khung `hello`/`sys`, chỉ phiên HOSE tới qua socket) và khi reconnect; khi phiên đang chặn mọi loại lệnh (`CLOSED`/`BREAK`) thì hỏi lại server mỗi 60 s (`tradingInfoRefetchInterval`) để bắt chuyển phiên HNX/phái sinh (VN30F mở 08:45). Kiểm tra phiên ở client chỉ để báo sớm; server vẫn là nơi quyết định.
- Phiếu lệnh (`OrderForm.tsx`, logic thuần ở `order-ticket.ts`): kiểm tra lô/bước giá/biên độ/tiền/T+2 và ước tính phí, thuế, ký quỹ qua `@gemtrade/trading-core`. Giá và khối lượng nhập theo kiểu vi-VN (`vi-number-input.ts`): `44.500` → 44500, `1.300,0` → 13000 ở `priceScale 1`, `1.000` → 1000; quá số lẻ của `priceScale` hoặc nhóm nghìn sai thì từ chối. Giá HĐTL hiển thị đã chia `10^priceScale` (`createScaledPriceFormatter`): dải Trần/TC/Sàn, thông báo bước giá/biên độ và sổ lệnh.
- `clientOrderId`: giữ nguyên khi gửi lại cùng phiếu (cùng mã, chiều, loại, khối lượng, giá); tạo mới sau khi thành công, khi đổi phiếu hoặc mã, và sau `409 ORDER_IDEMPOTENCY_KEY_REUSED`.
- Nút `Cơ sở` / `Phái sinh` (Ruling 16): mỗi loại tài khoản nhớ mã riêng, `Phái sinh` mặc định `VN30F1M`; chọn nhanh `VN30F1M`/`VN30F2M` chỉ ở tài khoản phái sinh; mã không giao dịch trên loại tài khoản đang chọn hiện "Mã này không giao dịch trên tài khoản …" và khóa nút đặt lệnh. Danh mục, chọn giai đoạn (`Giai đoạn n (đang dùng)`) và đặt lại chỉ có ở tài khoản cơ sở; phái sinh hiện `Danh mục phái sinh và ký quỹ: sắp có (S7)`.
- Sổ lệnh (`OrderBook.tsx`): giờ đặt theo giờ Việt Nam (`Asia/Ho_Chi_Minh`), dòng HĐTL hiện `VN30F1M → 41I1GC000`, nút `Hủy` chỉ ở lệnh chờ của giai đoạn đang dùng.
- Đặt lại (`ResetAccountDialog.tsx`): khóa kèm `Có thể đặt lại từ dd/MM/yyyy HH:mm` (giờ Việt Nam); hộp thoại `Tài khoản sẽ về 1.000.000.000 đ, lệnh đang chờ bị hủy. Lịch sử giai đoạn cũ vẫn xem được.`, nút `Đặt lại`, toast `Đã đặt lại tài khoản. Bắt đầu giai đoạn n.`; lỗi (ví dụ 429 từ tab khác) hiện toast và đóng hộp thoại.

## 6b. Thông báo và cảnh báo (`src/notifications/`, `src/pages/notifications/`, `src/pages/alerts/`, `src/pages/account/NotificationSettings.tsx`)

- **Chuông & trang thông báo (`F-12`):** `NotificationBell` trên `AppHeader` hiện badge số chưa đọc (ẩn khi 0, `"99+"` khi > 99), mở danh sách 10 mục gần nhất (`NotificationList`), bấm mục đánh dấu đọc (`POST /notifications/:id/read`) rồi điều hướng (`alert_*` → `/symbol/{symbol}`, `order_filled`/`margin_*`/`futures_settled` → `/trade`, `screen_changed` → `/screener`), nút "Đánh dấu đã đọc tất cả" và "Xem tất cả" → `/notifications` (phân trang cursor `nextCursor`). `useNotificationEvents` nghe `evt: notification` trên kênh `user:{id}` (an toàn với StrictMode), làm mới khoá `["notifications"]` và hiện toast tiếng Việt. Văn bản mọi `NotificationType` (gồm `formatScreenChanged`: tiêu đề `Bộ lọc "<screenName>" có thay đổi`, nội dung `Có <enteredCount> mã mới vào và <exitedCount> mã rời khỏi danh sách.`) + định dạng giờ VN `dd/MM/yyyy HH:mm` nằm ở `notification-text.ts`; ánh xạ mã lỗi screener và hiệu suất (`SCREENER_SNAPSHOT_MISSING`, `SCREEN_LIMIT_REACHED`, `SCREEN_NAME_TAKEN`, `SCREEN_QUERY_INVALID`, `PERFORMANCE_DATA_MISSING`) nằm ở `apps/web/src/auth/error-messages.ts`.
- **Cài đặt kênh (`BR-70`, `BR-71`, `F-13`):** `NotificationSettings` trên `/account` hiển thị bảng nhóm × kênh, khoá/mờ cột chưa kết nối (Telegram, Web Push kèm nút "Kết nối" khi server bật env) hoặc email chưa xác thực ("Xác thực email để nhận"), giờ yên lặng VN, lưu qua `PUT /notification-settings`; bản nháp chưa lưu không bị ghi đè khi refetch nền. Web Push đăng ký qua `use-push.ts` (`PushError`) và `public/sw.js` (mở/focus đúng `url` tuyệt đối khi bấm thông báo).
- **Quản lý cảnh báo (`/alerts`, `F-11`):** `AlertsPage` liệt kê cảnh báo (mã, mô tả điều kiện tiếng Việt, khung, chế độ, trạng thái, hết hạn giờ VN), tạm dừng/tiếp tục (`PATCH`), xoá có xác nhận (`DELETE`). `AlertForm` + `alert-form.ts` bám đúng `createAlertRequestSchema` (≤ 3 mệnh đề `all`, nhập số vi-VN, cooldown 300–86.400 s, ghi chú ≤ 200 ký tự), ánh xạ mọi `ALERT_ISSUE_CODES` (gồm `CROSS_NEEDS_SERIES`) và lỗi `422 ALERT_LIMIT` / `409` sang tiếng Việt trong `role="alert"`. Nút "Tạo cảnh báo" trên `SymbolPage` điều hướng tới `/alerts?symbol={symbol}`.

## 6c. Bộ lọc cổ phiếu `/screener` (`src/pages/screener/`, `F-14`, `F-15`)

- **Dữ liệu & URL (`screener-api.ts`, `use-screener.ts`, `screener-search.ts`, `screener-fields.ts`):** `useScreenerFields`, `useScreenerPresets`, `useScreenerRun` (`keepPreviousData`), `useSavedScreens`, `useSavedScreenMutations`. Toàn bộ `ScreenQuery` được đồng bộ hai chiều với search params của TanStack Router (`screenerSearchSchema`, `searchToScreenQuery`, `screenQueryToSearch`) để chia sẻ link trực tiếp. `parseViNumber` chuẩn hoá số nhập theo định dạng vi-VN (`44.500`, `1.300,0`, `0.125`).
- **Trình dựng điều kiện & bộ lọc mẫu (`ConditionBuilder.tsx`, `ConditionRow.tsx`, `PresetChips.tsx`):** `PresetChips` nạp 3 bộ lọc mẫu (`Giá trị`, `Tăng trưởng`, `Động lượng`) và nút đặt lại. `ConditionRow` giới hạn toán tử theo `kind` của trường (số: `gt`/`gte`/`lt`/`lte`/`between`, enum: `in`, boolean: `is`) với input được đồng bộ state; `ConditionBuilder` khoá nút "Thêm điều kiện" khi đạt `SCREEN_MAX_CONDITIONS` (10).
- **Bảng kết quả & xuất CSV (`ScreenerPage.tsx`, `ScreenerTable.tsx`):** dùng TanStack Table (`@tanstack/react-table`), sắp xếp phía server và phân trang theo `offset`/`limit`. Giá trị `null` hiển thị `"—"` (BR-82), các trường tỷ lệ hiển thị `%`, và mã có `priceSource === "live"` hiện chấm xanh (`title="Giá trực tiếp"`). Nút "Xuất CSV" gọi `POST /screener/export.csv` qua `ApiClient.sendBlob`, chỉ hiện khi người dùng đã xác thực email.
- **Bộ lọc đã lưu (`SavedScreensPanel.tsx`):** chỉ hiện với người dùng đã xác thực email; hỗ trợ lưu bộ lọc hiện tại, nạp lại, đổi tên, xoá, và bật/tắt `notifyOnChange` ("Theo dõi thay đổi"). Dòng có `query === null` hoặc `invalidReason !== null` hiển thị qua `InvalidSavedScreenItem` với nhãn `"Bộ lọc không còn hợp lệ"`, ẩn các nút nạp/đổi tên/theo dõi và chỉ giữ nút xoá. Lỗi API (`409 SCREEN_LIMIT_REACHED`, `409 SCREEN_NAME_TAKEN`) hiện tiếng Việt trong `role="alert"`.

## 6d. Bảng điều khiển cá nhân `/dashboard` (`src/pages/dashboard/`, `F-16`)

- **Lưới & chế độ chỉnh sửa (`DashboardPage.tsx`, `DashboardToolbar.tsx`, `WidgetCard.tsx`, `widget-meta.ts`, `use-dashboard.ts`):** dùng `react-grid-layout` (`GridLayout`, `useContainerWidth`, lưới 12 cột `DASHBOARD_GRID_COLS`) đọc/lưu bố cục qua `GET`/`PUT /dashboard/layout` (`useDashboardLayout`, `useSaveDashboardLayout`), mặc định `DEFAULT_DASHBOARD_LAYOUT`. `DashboardToolbar` bật/tắt chế độ "Sửa bố cục" (chỉ cho phép kéo `.widget-drag-handle` và đổi kích thước khi đang sửa), thêm/bớt từng widget trong `DASHBOARD_WIDGET_IDS`, đặt về "Mặc định", "Hủy", hoặc "Lưu". Lỗi lưu bố cục và lỗi gọi API trong các widget đều hiển thị trong `role="alert"`.
- **8 widget (`src/pages/dashboard/widgets/`):**
  - `account_overview` (`AccountOverviewWidget`): đọc `/accounts` + `/accounts/:id` kết hợp giá trực tiếp (`useSeedQuotes`, `useQuotesSnapshot`, `valuePosition`) hiển thị NAV cơ sở, lãi/lỗ trong ngày, tổng lãi/lỗ, tiền mặt, số vị thế mở và NAV phái sinh.
  - `performance` (`PerformanceWidget`): gọi `GET /performance` (`usePerformance`) với bộ chọn `PERFORMANCE_RANGES`, `BENCHMARK_SYMBOLS`, `PERFORMANCE_ACCOUNTS`; vẽ 2 đường chuẩn hoá gốc 100 bằng Lightweight Charts v5 (`createChart`, `LineSeries`) và hiển thị 6 chỉ số BR-90 (`twr`, `maxDrawdown`, `volatility`, `sharpe`, `beta`, `alpha`, `null` → `"—"`).
  - `allocation` (`AllocationWidget`): ghép vị thế cơ sở với `industry` từ `POST /screener/run` (`columns: ["industry"]`), hiển thị thanh ngang CSS thuần.
  - `watchlist_mini` (`WatchlistMiniWidget`): chọn watchlist (`/watchlists`), định dạng giá trực tiếp theo `useGroupQuotes("watchlist:{id}")` và `priceScaleOf`, liên kết sang `/symbol/$symbol`.
  - `recent_alerts` (`RecentAlertsWidget`): lọc `alert_fired` từ `/notifications`, định dạng bằng `formatNotification` + `formatVnDateTime`, điều hướng SPA qua `<Link>`.
  - `market_indices` (`MarketIndicesWidget`): đọc `/quotes` cho `VNINDEX`, `VN30`, `HNXINDEX`.
  - `top_movers` (`TopMoversWidget`): dùng lại `useGroupQuotes("HOSE")`, `topMovers`, `MoverList`.
  - `screen_watch` (`ScreenWatchWidget`): liệt kê bộ lọc đã lưu hợp lệ có `notifyOnChange = true` (`query !== null && invalidReason === null`, từ `/screener/saved`) cùng thông báo `screen_changed` gần nhất.

## 6e. Backtest chiến lược `/backtest`, `/backtest/$id` (`src/pages/backtest/`, `F-17`, `BR-103`…`BR-106`)

- **Dữ liệu & realtime (`use-backtest.ts`):** `useBacktestRuns` (`GET /backtests`, tối đa 20 lần chạy gần nhất), `useBacktestRun` (`GET /backtests/:id`, tự động poll mỗi `BACKTEST_POLL_INTERVAL_MS = 2000` ms khi `status` là `"queued"` hoặc `"running"`, dừng khi `"done"`/`"failed"`), `useCreateBacktest` (`POST /backtests` → chuyển sang `/backtest/$id`), `useBacktestUniverseOptions` (đọc watchlist qua `useWatchlists` và chỉ giữ bộ lọc đã lưu hợp lệ `invalidReason === null && query !== null` từ `useSavedScreens`), `useBacktestRealtimeRefresh` (đăng ký `user:{userId}`, lắng nghe sự kiện `notification`, `backtest_done` và `onReconnect`, an toàn với StrictMode, làm mới ngay `["backtests", "detail", id]` và `["backtests"]`).
- **Biểu mẫu & lịch sử (`/backtest`, `BacktestPage.tsx`, `BacktestForm.tsx`, `backtest-form.ts`, `BacktestRunList.tsx`):**
  - Người dùng chưa xác thực email (`!me.emailVerified`) thấy thông báo yêu cầu xác thực email; trang luôn hiển thị `BACKTEST_DISCLAIMER` (`BR-106`).
  - `buildBacktestSpec` đọc số kiểu vi-VN (`parseViNumber`), kiểm tra trước bằng `backtestSpecSchema`:
    - Phạm vi mã (`universe`): 1 mã (`symbol`), danh sách theo dõi (`watchlist`), hoặc bộ lọc đã lưu (`screen`, loại các mục có `invalidReason !== null` hoặc `query === null`); tự chọn mục đầu tiên sau khi dữ liệu tải bất đồng bộ.
    - Khoảng ngày `from` → `to` không vượt `BACKTEST_MAX_YEARS` (10 năm), khung giờ cố định `"1D"`.
    - Điều kiện mua (`entry`: 1..3 mệnh đề `AND`, `BACKTEST_MAX_ENTRY_CLAUSES = 3`) và điều kiện bán (`exit`: 0..3 mệnh đề `OR`, `BACKTEST_MAX_EXIT_CLAUSES = 3`), tái sử dụng `ClauseRow` và `parseClauses` từ `src/pages/alerts/{AlertForm.tsx,alert-form.ts}`.
    - Rủi ro & quy mô: chốt lời (`takeProfitPct`, tối đa 1000%), cắt lỗ (`stopLossPct`, tối đa 100%), số phiên giữ tối đa (`maxHoldDays`, 1..2500), `% NAV` (`positionPctNav`, mặc định `10%`), số vị thế tối đa (`maxPositions`, mặc định `10`, tối đa `BACKTEST_MAX_SYMBOLS`), vốn ban đầu (`initialCash`, mặc định `1.000.000.000`), chỉ số so sánh (`benchmark`: `VNINDEX`, `VN30`, `HNXINDEX`).
  - Lỗi API (gồm `429 BACKTEST_DAILY_LIMIT` → `"Bạn đã dùng hết 10 lần backtest hôm nay"` và `BACKTEST_EMPTY_UNIVERSE` trong `apps/web/src/auth/error-messages.ts`) hiển thị tiếng Việt trong `role="alert"`.
  - `BacktestRunList` hiển thị tối đa 20 lần chạy gần nhất kèm trạng thái tiếng Việt (`Đang chờ chạy`, `Đang chạy`, `Hoàn thành`, `Thất bại`), mô tả phạm vi (`describeUniverse`), khoảng ngày, giờ tạo VN (`formatVnDateTime`), TWR (`formatTwr`, `null` → `"—"`) và liên kết tới `/backtest/$id` (`BR-104`).
- **Trang kết quả (`/backtest/$id`, `BacktestResultPage.tsx`, `backtest-result.ts`, `BacktestEquityChart.tsx`, `BacktestMetricsGrid.tsx`, `BacktestTradesTable.tsx`, `BacktestWarningsBanner.tsx`):**
  - Luôn hiển thị `BACKTEST_DISCLAIMER` (`runQuery.data?.disclaimer ?? BACKTEST_DISCLAIMER`) ở mọi trạng thái (`queued`, `running`, `done`, `failed`, đang tải, lỗi hoặc chưa xác thực email; `BR-106`).
  - `BacktestWarningsBanner` dịch mã cảnh báo sang tiếng Việt qua `describeBacktestWarning` (`survivorship_bias`, `universe_truncated`; mã lạ giữ nguyên).
  - Trạng thái `done` hiển thị:
    - `BacktestEquityChart`: chuẩn hoá đường cong tài sản và chỉ số so sánh về mốc 100 (`normalizeEquitySeries`), vẽ bằng Lightweight Charts v5 (`createChart`, `LineSeries`, đồng bộ chủ đề qua `readChartPalette`).
    - `BacktestMetricsGrid`: 9 chỉ số (`buildBacktestMetricCells`: `twr`, `maxDrawdown`, `volatility`, `sharpe`, `beta`, `alpha`, `winRate`, `avgTradePnl`, `tradeCount`), giá trị `null` hiển thị `"—"`.
    - `BacktestTradesTable`: bảng giao dịch dùng `@tanstack/react-table` (`useLegacyTable`; cột mã liên kết `/symbol/$symbol`, ngày mua/bán, giá mua/bán, khối lượng, lãi/lỗ, % lãi/lỗ, phí, thuế, lý do đóng `EXIT_REASON_LABELS`).

## 7. Kiểm thử

| Loại | Nơi | Ghi chú |
|---|---|---|
| Unit/component | `apps/web/src/**/*.test.{ts,tsx}` (`vitest run`, môi trường jsdom) | `pnpm --filter @gemtrade/web test`; test dùng `RealtimeProvider` với `store`/`client` giả |
| E2E | `apps/web/e2e/{chart,account,realtime,alerts,dashboard,backtest}.spec.ts` (Playwright, chromium, 1 worker) | `pnpm --filter @gemtrade/web test:e2e`; tự khởi động API (`node ../api/dist/server.js`, cổng 3005, kèm `NOTIFY_LINK_SECRET`) và Vite (cổng 5175) với `reuseExistingServer: false`, cần `pnpm --filter @gemtrade/api build` trước, DB dev và Valkey/Mailpit đang chạy; bỏ qua `trading.spec.ts`; không chạy trong CI |
| E2E giao dịch | `apps/web/e2e/trading.spec.ts` (`playwright.trading.config.ts`) | `pnpm --filter @gemtrade/web test:e2e:trading`; khởi động API (3006), Worker `matcher,eod` (8096), Vite (5176), Valkey db 13, replay `2030-01-07`; cần `pnpm --filter @gemtrade/api --filter @gemtrade/worker build`, DB dev đã migrate, Valkey và Mailpit đang chạy, và không còn api/worker/processor nào khác subscribe trên Valkey 6380 (pub/sub dùng chung mọi db: `beforeAll` đọc `CLIENT LIST` và báo lỗi, kèm địa chỉ, khi có subscriber ngoài db 13); không chạy trong CI. Nội dung: nhập giá kiểu vi-VN, khớp lệnh live, lãi/lỗ tạm tính và màu, chặn T+2, phong tỏa `4.406.600 đ` rồi giải tỏa khi hủy, đặt lại giai đoạn kèm toast |
| Probe đo tay (không chạy CI) | `apps/web/e2e/board-load-probe.mjs` (RAM/FPS, N tab khách), `apps/web/e2e/latency-probe.mjs` (độ trễ `md:ticks` → trình duyệt theo từng tick, đọc `XRANGE md:ticks` sau khi chạy) | Cần API với `TRUST_PROXY=127.0.0.1`, `vite preview` và một replay đang chạy; cách chạy và kết quả ở `docs/superpowers/notes/p2-ram-remeasure.md`, `p2-latency.md` |
| Nội dung e2e | `chart`: RSI 14 trên legend bằng `indicators_daily.rsi14`; `account`: đăng ký, xác thực qua Mailpit, đăng nhập, watchlist, đăng xuất; `realtime`: hai tab `/board?group=VN30` hội tụ giá trong 3 s kèm nến 1m cập nhật trực tiếp, nến 5m gộp khung 1m live trong 3 s (BR-23), và watchlist đồng bộ hai tab trong 2 s (BR-11); `dashboard`: đăng ký, xác thực qua Mailpit, đăng nhập, chạy bộ lọc mẫu "Giá trị" trên `/screener` thấy bảng kết quả, mở `/dashboard` thấy widget `account_overview` ("Tổng quan tài khoản"); `backtest`: đăng ký, xác thực qua Mailpit, đăng nhập, gửi backtest 1 mã `FPT` trên `/backtest`, kiểm tra chuyển sang `/backtest/$id` hiện `"Đang chờ chạy"` và `BACKTEST_DISCLAIMER` |
