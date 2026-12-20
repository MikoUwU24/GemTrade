# 04. API, hợp đồng và dữ liệu

`apps/api` (Fastify 5, `src/app.ts`: `buildApp`), `packages/contracts` (Zod), `packages/db` (Kysely, `src/schema.ts` sinh bằng `pnpm db:codegen`). Toàn bộ route nằm dưới `API_PREFIX = /api/v1`, trừ WebSocket `/ws`.

## 1. Quy ước chung

| Mục | Giá trị |
|---|---|
| Lỗi | RFC 9457 `application/problem+json`: `{ type: "about:blank", title, status, detail?, code, currentVersion?, issues? }` (`apps/api/src/problem.ts`, `problemSchema`); không có `requestId` trong body |
| Thành công | Thân JSON trực tiếp theo schema (không bọc `data`); `204` không thân cho đăng xuất, xoá |
| Giá | Số nguyên; chia `10^priceScale` để hiển thị |
| Tài liệu máy | `GET /api/v1/openapi.json` (`@fastify/swagger`) |
| Cache | Đặt `Cache-Control` theo route (mục 2) |
| Giới hạn tần suất | Token bucket Valkey nguyên tử Lua (`apps/api/src/rate-limit/{token-bucket,plugin}.ts`: `takeToken`, `registerRateLimit` chia 2 pha — tầng theo IP chạy trước `registerSessionResolver` để không tra bảng `sessions`, tầng `userOrIp` chạy sau; `client-ip.ts` kiểm `CF-Connecting-IP` bằng `net.isIP`, IPv6 gom theo `/64`); `server.ts` cấp client Valkey riêng (`enableOfflineQueue: false`, `maxRetriesPerRequest: 0`) kết hợp kiểm tra trạng thái `ready` + timeout 50 ms để fail-open tức thì khi Valkey sự cố (tiết lưu log `warn` mỗi 10 s); vượt ngưỡng trả `429 RATE_LIMITED` + header `Retry-After` (giây, `>= 1`) |
| Header bảo mật | Hook `onSend` (`registerSecurityHeaders` trong `apps/api/src/app.ts`) gắn `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` trên mọi phản hồi HTTP (kể cả lỗi 4xx/5xx); CSP/HSTS và header cho SPA web cấu hình ở Caddy (`P8.4`) |
| Metrics nội bộ | `apps/api/src/metrics/{registry,server}.ts` + `apps/api/src/server.ts`: mở listener riêng `${METRICS_HOST}:${METRICS_PORT}` (mặc định `127.0.0.1:9464`, `GET /metrics`, `Cache-Control: no-store`, ghi log khi lỗi thu thập); cổng công khai trả `404` cho `/metrics`. Thu thập `collectDefaultMetrics`, `http_request_duration_seconds` (`method`, `route` = pattern `request.routeOptions.url ?? "unmatched"`, `status`), `ws_connections`, `ws_frames_sent_total` |
| Không có | CORS (web dùng cùng origin qua proxy), phân trang cursor |

Tầng giới hạn tần suất (`apps/api/src/rate-limit/plugin.ts`, khoá Valkey `rl:{tier}:{subject}`, IP qua `createClientIpResolver` theo `TRUST_PROXY`; chạy song song với khoá tài khoản `login-limiter.ts`):
- `POST /api/v1/screener/run`, `POST /api/v1/screener/export.csv`: **30 / phút**, khoá theo `user:{userId}` nếu đã xác thực, ngược lại `ip:{clientIp}`.
- `POST /api/v1/accounts/:accountId/orders`: **10 / giây**, khoá theo `user:{userId}` nếu đã xác thực, ngược lại `ip:{clientIp}`.
- `POST /api/v1/auth/login`: **10 / phút**, chỉ theo `ip:{clientIp}` (tầng riêng `login` để chặn credential stuffing theo IP mà vẫn giữ nguyên luồng `login-limiter.ts` 5 lần sai → `429 LOGIN_LOCKED`).
- `POST /api/v1/auth/register`, `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/resend-verification`: **5 / phút**, chỉ theo `ip:{clientIp}`.
- Route ghi của blog cộng đồng (tạo/sửa bài, ảnh, thích, bình luận, báo cáo): **30 / phút** chung một tầng `blog`, khoá theo người dùng (hoặc IP với khách).
- Các route còn lại: **300 / phút**, chỉ theo `ip:{clientIp}`.

## 2. Route HTTP

Xác thực: **G** = khách được; **A** = cần phiên (`requireAuth`); **V** = cần phiên và email đã xác thực (`requireVerifiedUser`); **Admin** = cần phiên với `role = "admin"` (`requireAdmin` trong `apps/api/src/auth/session.ts`: khách trả `401 UNAUTHENTICATED`, user thường trả `403 FORBIDDEN`).

### Thị trường (`apps/api/src/market/routes.ts`)

| Route | Auth | Tham số | Phản hồi | Cache-Control |
|---|---|---|---|---|
| `GET /bars` | G | `symbol` (≤ 24 ký tự `SYMBOL_MAX_LENGTH`, không phân biệt hoa thường; `VN30F1M`, `VN30F2M` resolve qua `resolveFuturesAlias` = `continuous_futures_on(ngày giao dịch VN của clock app)`, không dùng `now()` của Postgres; mã Mỹ như `AAPL.US`, `BRK.B.US`), `tf` ∈ `1m,5m,15m,1h,1D,1W,1M` (mặc định `1D`), `from`, `to`, `limit` 1–5000 (mặc định 1000) | `{ symbol, priceScale, timeframe, bars[{time,open,high,low,close,volume}] }` cũ → mới | `public, max-age=86400` nếu `to` có và trước hôm nay (ngày theo múi giờ sàn của mã: VN `Asia/Ho_Chi_Minh`, Mỹ `America/New_York`), ngược lại `no-store`. Mã Mỹ (F-31, BR-197): realtime (`US_REALTIME`) đọc `ohlcv_1m` và các khung gộp từ nó; mã trễ đọc `15m` từ `ohlcv_15m_delayed`, `1h` gộp bằng `time_bucket` từ bảng đó, `1D` trở lên từ `ohlcv_1d`; `1m` và `5m` của mã trễ trả `422 INSTRUMENT_MARKET_UNSUPPORTED` |
| `GET /instruments` | G | `q` (1–20 ký tự, tiền tố mã hoặc chứa tên), `limit` 1–50 (mặc định 20) | `{ instruments[] }` chỉ `status = listed` | |
| `GET /instruments/:symbol` | G | | Instrument + `market`, `currency`, `priceClass` (`realtime`\|`delayed`, chỉ mã Mỹ) + `cw` hoặc `future` + `liveSymbol` (mã thật để subscribe `q:`/`bar:`; `VN30F1M`/`VN30F2M` trả hợp đồng tháng gần hiện hành, mã khác trả chính nó) | `max-age=3600`; alias (`liveSymbol ≠ symbol`) chỉ `max-age=60` vì đổi khi roll tháng |
| `GET /quotes` | G (nhóm `watchlist:` cần phiên) | đúng một trong `symbols` (CSV, 1–2000 mã) hoặc `group` ∈ `VN30,HOSE,HNX,UPCOM,CW,FUT,US_UNIVERSE,US_REALTIME,NYSE,NASDAQ,watchlist:{uuid}` | `{ quotes[], session, priceScales }`; quote mã Mỹ kèm `freshness` `{class, asOf}` đọc từ Valkey `fresh:{sym}` (BR-174) | `max-age=1` |
| `GET /session` | G | | `{ phase, tradingDate, source, delayMs }` | `max-age=5` |
| `GET /market/meta` | G | `group` `HOSE`\|`HNX`\|`UPCOM`\|`VN30` | `{ symbols: [{ symbol, industry, issueShares }] }` từ `company_profiles` (null khi chưa có hồ sơ; F-22 R7) — `market/overview.ts`, `overview-routes.ts`, cache trong tiến trình 10 phút | `public, max-age=600` |
| `GET /market/volume-spikes` | G | `group`, `k` 1–10 (mặc định `VOLUME_SPIKE_K = 2`) | `{ asOfMark, spikes: [{ symbol, ratio, volume, averageVolume }] }`: `vol` của `quote:{sym}` chia `volume_profiles.avg_cum_volume` tại mốc 5 phút hiện tại (`sessionMark`, theo đồng hồ thị trường; `null` ngoài 09:00–14:49 VN), bỏ quote không thuộc ngày VN hiện tại (cuối tuần, ngày nghỉ), giữ `ratio >= k`, tối đa `VOLUME_SPIKES_MAX = 20` (F-22 R8) — cache 5 giây (BR-120) | `public, max-age=5` |
| `GET /market/:market/overview` | G | `market` `us`\|`xetra`\|`lse`\|`paris`\|`tse` | `MarketOverviewResponse`: `sessionDate`, `inSession`, `degraded`, `index`, `breadth`, `movers` (10 mã mỗi nhóm, ngưỡng `topMoversMinValueMinor`, BR-202; `tradedValueMinor` luôn theo đồng tiền của thị trường, mã LSE báo giá USD/EUR quy đổi bằng tỷ giá mới nhất, `null` khi thiếu tỷ giá), `heatmap` theo ngành và giá trị giao dịch (BR-203). Thị trường khác: `404 MARKET_NOT_FOUND` — `market-page-routes.ts`, `basket-snapshot.ts` (F-22, F-31) | `public, max-age=30` |
| `GET /market/:market/board` | G | `sort` `symbol`\|`changePct`\|`volume`\|`tradedValue`, `dir`, `sector?`, `page` ≥ 1 | `MarketBoardResponse`, 50 mã một trang (`MARKET_BOARD_PAGE_SIZE`); mã thiếu số liệu luôn xếp cuối | `public, max-age=30` |
| `GET /instruments/:symbol/overview` | G | | `SymbolOverviewResponse`: `returns`, `stats`, `sessionHours`, `corporateActions`, `peers`; thiếu dữ liệu là `null` (BR-204); áp dụng cả mã VN (không `peers`) — `symbol-overview.ts` | `public, max-age=30` |

Ba route trên đọc qua Valkey (`valkey-read-through.ts`, khoá `mkt:ov:*` dùng chung cho overview và board, `sym:ov:*` cho mã; TTL 900 s, khoá đổi theo nến mới nhất); Valkey lỗi thì tính thẳng từ DB. Độ tươi đọc trực tiếp, không cache.

### Khối ngoại và time & sales (`apps/api/src/market/foreign-routes.ts`, `foreign-queries.ts`, `trades-routes.ts`, F-23, BR-125…127)

| Route | Auth | Tham số | Phản hồi | Cache-Control |
|---|---|---|---|---|
| `GET /market/foreign/latest` | G | `symbols` CSV, tối đa `FOREIGN_LATEST_MAX_SYMBOLS = 100` (hơn thì `400 FOREIGN_TOO_MANY_SYMBOLS`) | `{ items: ForeignFlow[] }` từ hash `foreign:{sym}`, chỉ ảnh chụp có `ts` trong ngày VN hiện tại (khoá giữ 4 ngày nên ảnh chụp phiên trước bị bỏ; pipeline; khoá hỏng hoặc sai kiểu bị log và bỏ qua) | `no-store` |
| `GET /market/foreign/top` | G | `limit` 1–50 (mặc định 10) mỗi phía | `{ asOf, source: intraday\|daily, buy[], sell[] }`: mua chỉ `net > 0`, bán chỉ `net < 0`; có ảnh chụp hôm nay thì dùng, không thì ngày gần nhất trong `foreign_flows_daily` (dòng ngày có `ts` = 15:00 VN của ngày đó, client dùng `asOf`) | `no-store` (intraday) / `public, max-age=300` (daily) |
| `GET /market/foreign/:symbol` | G | `days` 1–120 (mặc định 30) | `{ symbol, intraday, days[] }` (ngày từ `foreign_flows_daily`, mới nhất trước) | `no-store` khi có `intraday`, ngược lại `public, max-age=300` |
| `GET /market/trades/:symbol` | G | `session` `current`\|`previous` (mặc định `current`) | `{ symbol, session, date, rows[] }` từ list `trades:{sym}:{date}` (tối đa 500, mới nhất trước); `current` = hôm nay nếu list tồn tại, không thì ngày giao dịch gần nhất trong `trading_calendar`; `previous` = ngày giao dịch trước đó, không có thì `rows: []` | `no-store` |

Đồng hồ của các route này là đồng hồ tường (`deps.clock`), không phải đồng hồ replay.

### Cơ bản mở rộng (`apps/api/src/fundamentals/routes.ts`, `queries.ts`, `statement-rows.ts`, `peer-median.ts`, F-25, BR-130, BR-131)

Mọi route G, `Cache-Control: public, max-age=3600`, `404 FUNDAMENTALS_NOT_FOUND` khi mã chưa có trong `instruments` hoặc chưa có dữ liệu `sync-financials`.

| Route | Tham số | Phản hồi |
|---|---|---|
| `GET /fundamentals/:symbol/statements` | `period` `year`\|`quarter` (mặc định `year`) | Kỳ mới nhất trước, tối đa `STATEMENT_PERIOD_LIMIT` (5 năm / 20 quý); dòng theo `companyType` (`normal`, `bank`, `insurance`, `securities`); ô VND chỉ nhận số nguyên an toàn, ngoài khoảng thì `null` kèm cảnh báo log (không làm tròn) |
| `GET /fundamentals/:symbol/peers` | | Cùng ngành (`company_profiles.industry`) tại `as_of` mới nhất của `gold.screener_snapshot`: `pe`, `pb`, `roe`, tăng trưởng doanh thu/lợi nhuận, nhãn kỳ `Qn/yyyy` hoặc `Năm yyyy`; trung vị mỗi chỉ số chỉ khi ≥ 5 mã có giá trị (BR-131), `medianReason: "fewer_than_5"` nếu bất kỳ trung vị nào null, `no_industry` khi mã không có ngành |
| `GET /fundamentals/:symbol/shareholders` | | `company_shareholders` theo `percentage` giảm dần, kèm `publicDate` và nguồn |
| `GET /fundamentals/:symbol/dividends` | | `corporate_actions` loại `cash_dividend`/`stock_dividend`, bỏ `status = 'conflict'` và `bonus_shares`, `ex_date` giảm dần (`exDate`, `recordDate`, `paymentDate`, tiền hoặc tỷ lệ) |

### Blog (`apps/api/src/blog/{routes,queries,render}.ts`, F-30, BR-155…159)

Bài công khai khi `status = 'scheduled' AND publish_at <= now()` (đăng lúc đọc, không có job; `publishedFilter` dùng ở mọi đường công khai, gồm SEO). Markdown render bằng `marked` rồi lọc bằng `sanitize-html` (allow-list; ảnh chỉ từ `/api/v1/blog/images/`) trong một hàm dùng chung cho preview, API bài và trang SEO (R9). Bài `market_view` luôn kèm `disclaimer` = `BLOG_MARKET_VIEW_DISCLAIMER` (BR-158).

| Route | Auth | Tham số | Phản hồi | Cache-Control |
|---|---|---|---|---|
| `GET /blog/posts` | G | `category?`, `symbol?`, `cursor?`, `limit` 1–30 (mặc định 20) | `{ items: BlogPostSummary[], nextCursor }` theo `publish_at` giảm dần, tie-break `id`; cursor lạ → `400 VALIDATION_FAILED` | `public, max-age=60` |
| `GET /blog/posts/:slug` | G | | `BlogPostPublic` (`html`, `disclaimer`, `publishedAt`, `contentUpdatedAt`, `symbols`, `cover`) | `public, max-age=60`; chưa đăng → `404 BLOG_POST_NOT_FOUND` |
| `GET /blog/images/:id` | G | | bytes ảnh với `Content-Type` đã lưu | `public, max-age=31536000, immutable`; `404 BLOG_IMAGE_NOT_FOUND` |

### Blog cộng đồng (`apps/api/src/blog/community/`, F-30, BR-207…214)

Dùng chung bảng `blog_posts` (`kind = 'community'`), renderer và ảnh với blog GemTrade. `publishedFilter` còn đòi `moderation = 'none'`, `deleted_at IS NULL` và tác giả bài cộng đồng chưa xóa tài khoản. `GET /blog/posts` nhận thêm `kind` (`official` mặc định\|`community`), `sort` (`new`\|`popular`: lượt thích 7 ngày, tối đa 30 bài, không cursor), `author` (`publicId`). HTML bài cộng đồng thêm `ugc` vào `rel` của link. Route ghi dùng tier `blog`.

| Route | Auth | Hành vi | Lỗi chính |
|---|---|---|---|
| `GET /blog/authors/:publicId` | G | `{ publicId, displayName, postCount }` | 404 `BLOG_AUTHOR_NOT_FOUND` khi không còn bài công khai |
| `GET /blog/posts/:slug/comments` | G | 20 bình luận gốc mỗi trang, cũ trước, kèm trả lời; cờ `isMine`, `canEdit`, `canDelete` theo người xem; `private, no-store` | 404 |
| `GET /blog/posts/:slug/me` | V | `{ liked, isAuthor, likeCount }`, `private, no-store` | 404 |
| `PUT`, `DELETE /blog/posts/:slug/like` | V | idempotent, trả trạng thái như trên | 409 `BLOG_OWN_CONTENT` |
| `POST /blog/posts/:slug/comments` | V | `{ body, parentId }` → 201 `{ id }` | 403 `BLOG_AUTHOR_BLOCKED`, 429 `BLOG_COMMENT_LIMIT` |
| `PATCH`, `DELETE /blog/comments/:id` | V | sửa trong 15 phút; xoá bởi người viết hoặc tác giả bài | 404, 409 `BLOG_COMMENT_EDIT_EXPIRED` |
| `POST /blog/reports` | V | `{ target, id, reason, note }` → 204; báo cáo mở thứ 5 đặt `auto_hidden` | 409 `BLOG_ALREADY_REPORTED`, `BLOG_OWN_CONTENT` |
| `/me/blog/posts[/:id]` | V | CRUD bài của mình; `PATCH` nhận `action` `save`\|`publish`\|`unpublish`; danh sách kèm `blocked` | 403, 409 `BLOG_POST_MODERATED`, 422 `BLOG_POST_EMPTY`, 429 `BLOG_POST_LIMIT` |
| `POST /me/blog/preview`, `POST /me/blog/images` | V | cùng renderer và kiểm tra ảnh với admin | 429 `BLOG_IMAGE_LIMIT` |
| `GET /admin/blog/reports` | admin | nội dung có báo cáo mở hoặc đã bị ẩn/gỡ (100 bài, 100 bình luận), người viết bị chặn | |
| `POST /admin/blog/moderation` | admin | `remove` (cần `reason`) hoặc `restore`; đóng mọi báo cáo đang mở | 404 |
| `PUT`, `DELETE /admin/blog/authors/:publicId/block` | admin | chặn (cần `reason`), bỏ chặn → 204 | 404 `BLOG_AUTHOR_NOT_FOUND` |

### Quản trị blog (`apps/api/src/blog/{admin-routes,admin-posts}.ts`, hook `requireAdmin` ở `onRequest`, BR-155, BR-156, BR-157)

| Route | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|
| `GET /admin/blog/posts` | `state?` (`draft`\|`scheduled`\|`published`\|`hidden`), `cursor?` | danh sách `BlogPostAdmin` (mọi trạng thái) | 400 cursor lạ |
| `GET /admin/blog/posts/:id` | | `BlogPostAdmin` | 404 `BLOG_POST_NOT_FOUND` |
| `POST /admin/blog/posts` | `BlogPostCreate` | 201 bản nháp | 409 `BLOG_SLUG_TAKEN`, 422 `BLOG_UNKNOWN_SYMBOL`, 422 `BLOG_IMAGE_NOT_FOUND` |
| `PATCH /admin/blog/posts/:id` | `BlogPostUpdate` (trường bài + `action` `save`\|`publish`\|`schedule`\|`hide`\|`draft`; `publishAt` chỉ đi với `schedule`) | 200; sửa nội dung bài đã đăng ghi `content_updated_at` (BR-156) | 404, 409, 422 như trên |
| `DELETE /admin/blog/posts/:id` | | 204 | 409 `BLOG_POST_NOT_DRAFT` (chỉ xoá nháp) |
| `POST /admin/blog/preview` | `{ bodyMd, category }` | `{ html }` cùng renderer | 400 |
| `POST /admin/blog/images` | body thô `image/jpeg`\|`image/png`\|`image/webp`, ≤ `BLOG_IMAGE_MAX_BYTES = 2_097_152` (parser `bodyLimit` = max + 1) | 201 `{ id, url }` (lưu vào `blog_images` trong Postgres); tier rate limit `screener` | 413 `BLOG_IMAGE_TOO_LARGE`, 415 `BLOG_IMAGE_TYPE` (magic bytes phải khớp `Content-Type`), 403 cho người không phải admin trước khi đọc thân |

Chi tiết `bars`: `from`/`to` là epoch ms (chuỗi chữ số) với `1m,5m,15m,1h` và `YYYY-MM-DD` với `1D,1W,1M`, sai dạng là `400 VALIDATION_FAILED` (`validateRangeParameter`); `time` trả về cùng dạng (epoch ms chuỗi hoặc ngày). `1D` đọc `ohlcv_1d` (giá điều chỉnh), `1W`/`1M` gom `time_bucket('1 week' | '1 month')` từ `ohlcv_1d`, intraday đọc `ohlcv_1m`/`ohlcv_5m`/`ohlcv_15m`/`ohlcv_1h` (`market/queries.ts`). `time_bucket` tuần căn thứ Hai.

Chi tiết `quotes` (`market/quotes.ts`): đọc `quote:{sym}` bằng pipeline; mã thiếu thì dựng quote dự phòng từ `reference_prices` của ngày VN (không có thì `ohlcv_1d.close` gần nhất), `vol = 0`, `ts = 0`, biên bằng số nguyên theo loại: index 0%, CW/future 7%, HOSE 7%, HNX 10%, UPCOM 15%. `group = CW|FUT|sàn` giới hạn `QUOTES_SYMBOLS_MAX = 2000`, chỉ `status = listed`; sàn chỉ gồm stock/etf. `watchlist:{id}` của khách hoặc người khác là `404 NOT_FOUND`. `session` lấy từ `phase:HOSE` trong `sys:state` (mặc định `CLOSED`). `symbols` chấp nhận alias `VN30F1M`/`VN30F2M`: đọc quote của hợp đồng tháng gần, trả dưới tên alias. `/session`: `delayMs` = `now − ts` mới nhất của mọi `quote:*`, quét bằng `SCAN` (`MATCH quote:*`, `COUNT 1000`, không dùng `KEYS`) và cache trong tiến trình 5 s (`TtlCache`, `LATEST_QUOTE_TS_TTL_MS = 5000`; dùng chung một lần tải đang chạy, lỗi không được cache), ngoài ra có header; `source` từ `sys:state.source` hoặc `unknown`.

### Auth (`apps/api/src/auth/routes.ts`, prefix `/api/v1/auth`)

| Route | Auth | Thân | Thành công | Lỗi chính |
|---|---|---|---|---|
| `POST /register` | G | `{email, password, nickname, acceptTerms: true}` | 201 `{verificationEmail: "sent"\|"failed"}` | 409 `EMAIL_TAKEN`, 422 `PASSWORD_TOO_SHORT`/`PASSWORD_TOO_COMMON` |
| `POST /verify-email` | G | `{token}` | 204 | 400 `TOKEN_INVALID`, 410 `TOKEN_USED`/`TOKEN_EXPIRED` |
| `POST /resend-verification` | A | | 200 `{verificationEmail}` | 409 `EMAIL_ALREADY_VERIFIED`, 429 `RESEND_TOO_SOON` |
| `POST /login` | G | `{email, password}` | 204 + cookie `gt_session` | 401 `INVALID_CREDENTIALS`, 429 `LOGIN_LOCKED` |
| `POST /logout` | G | | 204, xoá cookie | |
| `GET /me` | A | | `{id, email, nickname, role, emailVerified}` | 401 `UNAUTHENTICATED` |
| `PATCH /me` | A | `{nickname}` | 200 `Me` | 429 `NICKNAME_CHANGE_TOO_SOON` |
| `GET /sessions` | A | | `{sessions[{id, createdAt, lastSeenAt, userAgent, current}]}` (đã lọc phiên hết hạn) | |
| `DELETE /sessions/:id` | A | | 204 | 404 `SESSION_NOT_FOUND` |
| `POST /forgot-password` | G | `{email}` | luôn 204 | |
| `POST /reset-password` | G | `{token, password}` | 204, xoá mọi phiên và cookie | 400/410 token, 422 mật khẩu |
| `DELETE /account` | A | `{password}` | 204 (xoá mềm, xoá mọi phiên) | 403 `INVALID_PASSWORD`, 429 `ACCOUNT_DELETE_LOCKED` |

Luật chi tiết ở [05](05-accounts-watchlists.md).

### Thông báo (`apps/api/src/notifications/routes.ts`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /notifications` | V | `cursor` (`<createdAt>\|<id>`), `limit` 1–100 (mặc định 20) | 200 `{items[], nextCursor}` mới nhất trước | 400 `VALIDATION_FAILED`, 401, 403 |
| `GET /notifications/unread-count` | V | | 200 `{count}` | 401, 403 |
| `POST /notifications/:id/read` | V | | 204 (idempotent; chỉ sở hữu) | 404 `NOT_FOUND`, 401, 403 |
| `POST /notifications/read-all` | V | | 200 `{updated}` | 401, 403 |
| `GET /notification-settings` | A | | 200 `NotificationSettings` (ghép mặc định theo `email_verified_at`, `telegram_chats`, `push_subscriptions`) | 401 |
| `PUT /notification-settings` | A | `NotificationSettingsUpdate` (`quiet`, `preferences`; không chứa `channels`) | 200 `NotificationSettings` | 400, 401, 422 `VALIDATION_FAILED` (bật kênh chưa kết nối / email chưa xác thực) |
| `GET /notifications/unsubscribe` | G | `?token=<HMAC-SHA256>` (ký bằng `NOTIFY_LINK_SECRET` ≥ 32 ký tự) | 200 HTML ngắn tiếng Việt, tắt email cho nhóm trong token | 400 (token thiếu/sai chữ ký). *Chưa có rate limiter trên API; chữ ký HMAC là lớp bảo vệ duy nhất.* |
| `POST /notification-channels/telegram/link` | A | | 201 `{url, expiresAt}` (mã dùng 1 lần, hạn 10 phút) | 401, 422 `VALIDATION_FAILED` (thiếu `TELEGRAM_BOT_USERNAME`) |
| `DELETE /notification-channels/telegram` | A | | 204 (gỡ `telegram_chats`) | 401 |
| `GET /notification-channels/push/key` | A | | 200 `{publicKey}` | 401, 422 `VALIDATION_FAILED` (thiếu `VAPID_PUBLIC_KEY`) |
| `POST /notification-channels/push` | A | `{endpoint (https://), keys: {p256dh, auth}}` | 204 (upsert `push_subscriptions`) | 400, 401 |
| `DELETE /notification-channels/push` | A | `{endpoint? (https://)}` | 204 (xoá 1 hoặc toàn bộ subscription của user) | 400, 401 |

### Cảnh báo (`apps/api/src/alerts/routes.ts`, hook `requireVerifiedUser`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /alerts` | V | | 200 `{alerts[]}` mới nhất trước | 401, 403 |
| `GET /alerts/:id` | V | | 200 `Alert` | 404 `ALERT_NOT_FOUND` |
| `POST /alerts` | V | `CreateAlertRequest` (`symbol`, `timeframe`, `condition`, `mode`, `cooldownSec?`, `note?`) | 201 `Alert` (hết hạn sau 90 ngày; phát `alerts:changed`) | 400 `ALERT_CONDITION_INVALID` (+`issues`), 422 `ALERT_LIMIT` (≤ 50 hoạt động)/`ALERT_INSTRUMENT_INACTIVE` |
| `PATCH /alerts/:id` | V | `{status: "active"\|"paused"}` | 200 `Alert` (phát `alerts:changed`) | 404 `ALERT_NOT_FOUND`, 409 `ALERT_EXPIRED`/`ALERT_INSTRUMENT_INACTIVE`/`ALERT_STATUS_CONFLICT`, 422 `ALERT_LIMIT` |
| `DELETE /alerts/:id` | V | | 204 (phát `alerts:changed` `delete`) | 404 `ALERT_NOT_FOUND` |

### Watchlist (`apps/api/src/watchlist/routes.ts`, hook `requireVerifiedUser`)

| Route | Header | Thân | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /watchlists` | | | `{watchlists[]}` cũ trước | |
| `GET /watchlists/:id` | | | `Watchlist` + `ETag: "<version>"` | 404 `NOT_FOUND` |
| `POST /watchlists` | | `{name, symbols[]}` | 201 + `ETag` | 422 `WATCHLIST_LIMIT`/`UNKNOWN_SYMBOL` |
| `PUT /watchlists/:id` | `If-Match: "<version>"` | `{name, symbols[]}` | 200 + `ETag` | 428 `PRECONDITION_REQUIRED`, 412 `WATCHLIST_VERSION_CONFLICT` (+`currentVersion`), 404, 422 |
| `DELETE /watchlists/:id` | `If-Match` | | 204 | 428, 412, 404 |

### Giao dịch cơ sở (`apps/api/src/trading/routes.ts`, hook `requireVerifiedUser`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /accounts` | V | | 200 `{accounts[]}` (tạo idempotent `base` 1 tỷ + `derivatives` 500 triệu và trả kèm tài khoản thi đấu với `purpose`, `seasonId`) | |
| `GET /accounts/:accountId` | V | | 200 `AccountDetail` (`base`, `derivatives` hoặc `international`: `wallets[]`, `navUsdCents`, `positions[]`, `marketStatus` suy ra như `ORDER_MARKET_DEGRADED` cho Mỹ, `marketStatuses` cho cả năm thị trường `us`/`xetra`/`lse`/`paris`/`tse`; tài khoản thi đấu (BR-199) có `navUsdCents: null`, một ví và `season {market, currency, navMinor}`; `navUsdCents` định giá vị thế theo đơn vị nhỏ nhất của ví (giá ÷ `priceDivisor`, làm tròn xuống) rồi quy USD bằng `fx_rates`) | 404 |
| `POST /accounts/:accountId/reset` | V | | 200 `AccountSummary` (giai đoạn mới, khóa 7 ngày; từ chối tài khoản thi đấu) | 404, 409 `ACCOUNT_NOT_RESETTABLE`, 429 `ACCOUNT_RESET_TOO_SOON` |
| `GET /instruments/:symbol/trading-info` | G | | 200 `TradingInfo` (pha, biên độ, bước giá, phí, `contractSymbol`; mã Mỹ thêm `us` `{minTradablePrice, mktHoldBps, secFeeSellPerMillion, refPrice}`; mã XETRA/LSE/Paris/TSE thêm `international` `{market, currency, priceDivisor, buyFeeBps, sellFeeBps, buyTaxBps, mktHoldBps, refPrice, band}`, `band` `{ceiling, floor}` chỉ có ở TSE) | 404 |
| `POST /accounts/:accountId/orders` | V | `OrderPlaceBody` (`clientOrderId` — tiền tố `cond-` bị cấm, `symbol`, `side`, `type`, `quantity`, `limitPrice?`, `exits?` `{stopLoss?, takeProfit?}` cho lệnh mua tài khoản cơ sở và cả hai chiều mua/bán tài khoản phái sinh; chiều chân thoát ngược chiều lệnh cha) | 201 `Order` (kèm `requestedSymbol` nếu là alias, `exitConditionalOrderIds` khi có `exits`; lặp lại idempotent trả lại cùng id) | 409 `ORDER_IDEMPOTENCY_KEY_REUSED`/`ACCOUNT_STATUS_INACTIVE`/`SEASON_NOT_RUNNING`, 422 `UNKNOWN_SYMBOL`/`ORDER_*`/`CONDITIONAL_*`, 503 `ACCOUNT_LOCK_TIMEOUT`. Lặp lại cùng `clientOrderId` nhưng `exits` khác → 409 `ORDER_IDEMPOTENCY_KEY_REUSED`. |
| `GET /accounts/:accountId/orders` | V | `?tradingDate=YYYY-MM-DD` (mặc định hôm nay VN; tài khoản quốc tế không truyền ngày thì lấy ngày giao dịch hiện tại của từng sàn, `listOrdersBySession`) | 200 `{orders[]}` | 404 |
| `GET /accounts/:accountId/orders/:orderId` | V | | 200 `OrderDetail` (`fills[]`) | 404 |
| `POST /accounts/:accountId/orders/:orderId/cancel` | V | | 200 `Order` (idempotent nếu đã `cancelled`) | 404, 409 `ORDER_STATUS_NOT_CANCELLABLE`, 503 |
| `POST /accounts/:accountId/orders/:orderId/replace` | V | `OrderReplaceBody` (`limitPrice`, `clientOrderId` mới) | 201 `Order` mới cho tài khoản cơ sở (`placeBaseOrderInTx`) và phái sinh (`placeFuturesOrderInTx` qua kiểm tra ký quỹ; lệnh cũ `cancelled`; chân thoát `active` chuyển sang lệnh mới qua `reparentConditionalOrders`) | 404, 409 `ORDER_NOT_REPLACEABLE` (không phải LO đang chờ, hoặc đã khớp một phần), 422 `ORDER_REPLACE_UNSUPPORTED` (tài khoản quốc tế) / `ORDER_*` (gồm `ORDER_MARGIN_INSUFFICIENT`) của lệnh mới (rollback, lệnh cũ giữ nguyên), 503 |
| `GET /accounts/:accountId/chart-overlay?symbol=` | V | | 200 `ChartOverlay` (`position`, `pendingOrders[]` kèm `replaceable` cho LO mở chưa khớp của tài khoản cơ sở và phái sinh, `conditionalOrders[]` kèm `side`, `fills[]` của giai đoạn đang xem, `events[]`, `liquidationPrice`) | 404 (tài khoản của người khác), 422 `UNKNOWN_SYMBOL` |
| `GET /accounts/:accountId/journal` | V | | 200 `JournalResponse` (`trips[]`, `openTrips[]`, `summary`, `notes[]`, `exportsLeftToday`) | 404 |
| `PUT /accounts/:accountId/orders/:orderId/note` | V | `OrderNoteBody` (`reason`, `exitPlan` ≤ 2.000 ký tự, `tag` 1–40 hoặc `null`) | 200 `OrderNote` | 400, 404 |
| `GET /accounts/:accountId/exports/:file` | V | `file` = `orders.csv` \| `fills.csv` \| `ledger.csv` | 200 `text/csv` UTF-8 BOM, `content-disposition: attachment; filename="gemtrade-<kind>-<id8>-p<periodNo>.csv"` | 404 (không trừ lượt), 429 `EXPORT_DAILY_LIMIT` (10/ngày VN) |
| `POST /internal/jobs/{name}` (worker `eod`) | `Authorization: Bearer <INTERNAL_JOBS_TOKEN>` | JSON `{"tradingDate": "YYYY-MM-DD"}` | 200 kết quả job (`settle-t2`, `apply-corporate-actions`, `expire-instruments`, `reconcile-ledger`, `mark-to-market`, `screen-diff`, `expire-conditional-orders`, `calendar-reminders`, `apply-us-corporate-actions`, `apply-eu-corporate-actions`, `apply-tse-corporate-actions`, `purge-deleted-users`); job Dagster đồng bộ quyền là `corporate_actions` (asset `corporate_actions_sync`) | 400, 401, 404, 409 `JOB_ALREADY_RUNNING` |

### Tài khoản quốc tế và đổi tiền (`apps/api/src/trading/{account-routes,fx-routes,international-account,fx-orders,place-order}.ts`, F-31, hook `requireVerifiedUser`)

Mọi route dưới prefix `/api/v1`. Tài khoản quốc tế dùng lại `GET /accounts/:accountId`, các route lệnh và `POST /accounts/:accountId/reset` ở bảng trên.

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `POST /trading/accounts/international` | V | | 201 `{account}` (mở idempotent theo người dùng, bốn ví `USD/EUR/GBP/JPY`, ví USD `10.000.000` cent = 100.000 USD, BR-188) | 409 `ACCOUNT_INTERNATIONAL_EXISTS` |
| `POST /trading/fx-orders` | V | `fxOrderCreateSchema` (`clientOrderId` `^[A-Za-z0-9_-]{1,64}$`, `from`, `to`, `amount` theo đơn vị nhỏ nhất của ví nguồn) | 201 `FxOrder` `pending` (phong tỏa ví nguồn ngay), 200 nếu gửi lại cùng `clientOrderId` | 404, 409 `ORDER_IDEMPOTENCY_KEY_REUSED`, `ACCOUNT_STATUS_INACTIVE`, 422 `FX_SAME_CURRENCY`, `FX_CASH_INSUFFICIENT`, 503 `ACCOUNT_LOCK_TIMEOUT` |
| `GET /trading/fx-orders` | V | | 200 `{orders[]}` | |
| `DELETE /trading/fx-orders/:id` | V | | 200 `FxOrder` `cancelled` (nhả tiền) | 404 `FX_ORDER_NOT_FOUND`, 409 `FX_ORDER_NOT_PENDING` |
| `GET /trading/fx-rates` | V | | 200 `{rates: {EURUSD, GBPUSD, USDJPY}, asOf}` (chuỗi thập phân hoặc `null`; tỷ giá tham khảo cho hộp thoại đổi tiền) | |

Đặt lệnh trên tài khoản `international` (`place-order.ts`, BR-178, BR-180, BR-181, BR-190). XETRA, LSE, Paris, TSE (`international-market.ts`, `intlMarketPolicyFor`): phiên từ `trading_calendar` của thị trường (giờ nghỉ trưa là đóng cửa), LO/MKT, ví đúng đồng tiền sàn, lô 100 ở TSE (`ORDER_QUANTITY_LOT_INVALID`), bước giá theo bảng, TSE ngoài trần/sàn `ORDER_PRICE_OUT_OF_BAND` và không có giá đóng cửa phiên trước `ORDER_PRICE_LIMITS_UNAVAILABLE`, MKT mua TSE phong tỏa ở giá trần; phí 10 bps, thuế tem LSE 0,5 % và FTT Paris 0,4 % (mã `ftt = true`) chỉ trên lệnh mua. Mỹ: chỉ mã `market = 'us'`, chỉ LO/MKT, chỉ trong phiên thường của ngày từ `trading_calendar` (nửa phiên được tôn trọng), ví USD đủ tiền (không tự đổi), mua mã đã rời `US_UNIVERSE` bị từ chối, MKT mua phong tỏa `latest_prices.close × 1,05`. Lỗi: `422 ORDER_SESSION_CLOSED`, `ORDER_MARKET_DEGRADED`, `ORDER_PRICE_LOST`, `ORDER_INSTRUMENT_OUT_OF_BASKET`, `ORDER_CASH_INSUFFICIENT`, `ORDER_PRICE_OUT_OF_BAND` (giá dưới 1 USD), `INSTRUMENT_MARKET_UNSUPPORTED` (mã VN vào tài khoản quốc tế và ngược lại).

Tính năng chỉ dành cho VN trả `422 INSTRUMENT_MARKET_UNSUPPORTED` khi nhận mã Mỹ (`assertVnInstrument`, `apps/api/src/market/guards.ts`): cảnh báo, lệnh điều kiện, screener, backtest, khối ngoại, time & sales, cơ bản. Bảng giá `/board`, tổng quan thị trường chỉ liệt kê `market = 'vn'`; watchlist trộn mã VN và Mỹ (BR-196), mỗi dòng có `market`, `currency`, `priceScale` và `freshness` cho mã Mỹ.

### Cấu hình biểu đồ (`apps/api/src/chart-layouts/routes.ts`, `queries.ts`, hook `requireVerifiedUser`, F-20)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /chart-layouts/:symbol` | V | header `X-Expected-User` (tuỳ chọn, phải bằng người dùng của cookie) | 200 `ChartLayoutResponse` + `ETag: "<version>"` | 403 (lệch `X-Expected-User`), 404 `CHART_LAYOUT_NOT_FOUND` |
| `PUT /chart-layouts/:symbol` | V | `ChartLayout` (`chartType`, `indicators`, `compare` ≤ 3, `layers`, `drawings` ≤ 200); `If-Match: "<version>"` khi đã có bản lưu | 201 (bản đầu) / 200 + `ETag`, phát `chart_layout_changed` | 412 `CHART_LAYOUT_VERSION_CONFLICT` (kèm `current` hoặc `null`), 422 `CHART_DRAWING_SYMBOL_LIMIT` (mã thứ 51 có hình vẽ), 400 |

Mã alias `VN30F1M`/`VN30F2M` giữ khoá riêng theo mã route và cột `instrument_symbol` trỏ hợp đồng thật (migration `20270524000003`).

### Lệnh điều kiện (`apps/api/src/trading/conditional-routes.ts`, `conditional-orders.ts`, hook `requireVerifiedUser`, F-26)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /accounts/:accountId/conditional-orders` | V | | 200 `{conditionalOrders[]}` (kèm `side`, mới nhất trước) | 404 |
| `POST /accounts/:accountId/conditional-orders` | V | `ConditionalOrderCreateBody` (`clientRequestId`, `symbol`, `quantity`, `stopLoss?`, `takeProfit?`; mỗi chân `triggerPrice`, `orderType` `LO`\|`MKT`, `limitPrice` bắt buộc với `LO`; hai chân = OCO; không nhận `side`, server tự suy từ loại tài khoản và vị thế) | 201 `{conditionalOrders[]}` (chấp nhận tài khoản `base` và `derivatives`; trên `derivatives` phân giải alias `VN30F1M`/`VN30F2M` về hợp đồng thật qua `resolveFuturesAlias`, suy `side = closingSide(netQuantity)`, lô 1, `expiresOn = min(30 phiên, lastTradingDate)`); lặp lại cùng `clientRequestId` + nội dung → 200 cùng hàng | 404, 409 `ORDER_IDEMPOTENCY_KEY_REUSED`/`ACCOUNT_STATUS_INACTIVE`, 422 `CONDITIONAL_ACCOUNT_KIND` (tài khoản quốc tế)/`CONDITIONAL_LIMIT_REACHED`/`CONDITIONAL_POSITION_INSUFFICIENT`/`CONDITIONAL_TICK_SIZE`/`CONDITIONAL_OCO_ORDER`/`ORDER_QUANTITY_LOT_INVALID` (cơ sở không chẵn lô)/`ORDER_CONTRACT_UNRESOLVED`/`ORDER_INSTRUMENT_NOT_TRADABLE`/`UNKNOWN_SYMBOL`, 503 `ACCOUNT_LOCK_TIMEOUT` |
| `POST /accounts/:accountId/conditional-orders/:conditionalOrderId/replace` | V | `ConditionalReplaceBody` (`triggerPrice`, `limitPrice?`) | 200 lệnh điều kiện đã đổi giá (hỗ trợ cả tài khoản `base` và `derivatives`, kiểm bước giá và thứ tự OCO theo `side` của hàng) | 404, 409 `CONDITIONAL_NOT_ACTIVE`, 422 `CONDITIONAL_ACCOUNT_KIND`/`CONDITIONAL_TICK_SIZE`/`CONDITIONAL_OCO_ORDER` |
| `DELETE /accounts/:accountId/conditional-orders/:conditionalOrderId` | V | | 200 `{conditionalOrders[]}` (lệnh và chân OCO cùng nhóm, `cancel_reason = 'user'`) | 404, 409 `CONDITIONAL_NOT_ACTIVE` |

`POST` dùng tầng giới hạn `orders` (10/giây/người dùng) như đặt lệnh thường (`apps/api/src/rate-limit/plugin.ts`). Giới hạn 50 lệnh đang chờ (`CONDITIONAL_ORDERS_ACTIVE_MAX`) được đếm sau khi khóa hàng tài khoản; hạn `expiresOn` = 30 phiên giao dịch (`CONDITIONAL_ORDER_TTL_SESSIONS`) cho cơ sở, và `min(30 phiên giao dịch, future_details.last_trading_date)` (`futuresConditionalExpiryDate`) cho HĐTL (không roll sang hợp đồng mới).

### Lịch sự kiện (`apps/api/src/calendar/routes.ts`, `queries.ts`, F-24)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /calendar/events` | G (`scope=all`), A (`watchlist`, `holdings`) | `from`, `to` (ISO, `to >= from`, ≤ 62 ngày — `CALENDAR_MAX_SPAN_DAYS`), `scope` `all`\|`watchlist`\|`holdings` (mặc định `all`) | 200 `{events[]}`: `{date, kind, symbol, title, detail}`; `kind` `ex_date`/`record_date`/`payment_date` (từ `corporate_actions`, bỏ `status = 'conflict'`), `cw_last_trading`/`cw_maturity` (`cw_details`), `futures_last_trading` (`future_details`), `holiday` (`trading_calendar`, chỉ ngày thường); sắp theo ngày, loại, mã | 401 (scope cần đăng nhập), 422 `CALENDAR_RANGE_INVALID` |

`watchlist` lọc theo mọi mã trong các watchlist của người dùng; `holdings` theo mã có vị thế `> 0` (cơ sở) hoặc `net_qty <> 0` (phái sinh) ở tài khoản `active`. Ngày nghỉ luôn được trả cùng sự kiện của mã.

### Tin tức (`apps/api/src/news/routes.ts`, `queries.ts`, F-29)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /news` | G (`watchlist=true` cần phiên) | `NewsListQuery`: `region` `vn`\|`us`\|`eu`\|`jp` (mặc định `vn`), `source?`, `symbol?` (viết hoa), `watchlist?` (`"true"`/`"false"`), `cursor?`, `limit` 1–50 (mặc định 20) | 200 `{ items: NewsItem[], nextCursor }` mới nhất trước, phân trang keyset `(published_at, id)` (cursor mang `published_at::text` để giữ micro giây); `symbols` bỏ tag đã gỡ (`removed_at`). `symbol` và `watchlist` lọc giao nhau. `Cache-Control: public, max-age=60` (lọc watchlist: `private, no-store`) | 401 `UNAUTHENTICATED`, 422 `NEWS_CURSOR_INVALID` |
| `GET /news/regions` | G | | 200 `{ regions }`: khu vực có nguồn đang bật và có tin của nguồn đó trong 7 ngày (`NEWS_REGION_ACTIVE_DAYS`, BR-164), thứ tự `vn`, `us`, `eu`, `jp` | — |

### Quản trị tin tức (`apps/api/src/news/admin-routes.ts`, hook `requireAdmin`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /admin/news/sources` | Admin | | 200 `{ sources: NewsSource[] }` (gồm `consecutiveFailures`, `lastFetchedAt`, `lastError`) | 401, 403 |
| `PATCH /admin/news/sources/:id` | Admin | `{ enabled }` | 200 `NewsSource` (BR-150) | 401, 403, 404 `NEWS_SOURCE_NOT_FOUND` |
| `DELETE /admin/news/:id/symbols/:symbol` | Admin | | 204; đặt `news_item_symbols.removed_at` (giữ lần gỡ đầu; lần lấy tin sau không gắn lại) (BR-153) | 401, 403, 404 `NEWS_TAG_NOT_FOUND` |
| `GET /admin/news/aliases` | Admin | `symbol` | 200 danh sách tên gọi dùng gắn mã tin quốc tế (BR-161) | 401, 403 |
| `PATCH /admin/news/aliases/:symbol/:alias` | Admin | `{ enabled }` | 200; job tin tức không bật lại tên đã tắt | 401, 403, 404 `NEWS_ALIAS_NOT_FOUND` |

### Trang công khai cho SEO (`apps/api/src/seo/routes.ts`, `page.ts`, `escape.ts`, BR-159)

| Route | Auth | Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /page/:name` | G | `name` `home`\|`news`\|`market`\|`blog` (`blog`: danh sách bài đã đăng, F-30) | 200 `text/html; charset=utf-8`: `index.html` của bản build web (`WEB_INDEX_HTML`, đọc một lần lúc khởi động; thiếu `<title>` hoặc `<div id="root"></div>` thì API không khởi động) với `<title>`, `meta description`, `canonical`, `og:*`, `twitter:card` theo `PAGE_HEADS`, và trong `#root` một đoạn HTML tĩnh: `h1`, mô tả, 10 (`home`) / 30 (`news`) tiêu đề tin `vn` mới nhất. Mọi giá trị chèn vào đều qua `escapeHtml`. `Cache-Control: public, max-age=60` | 404 `NOT_FOUND` khi chưa đặt `WEB_INDEX_HTML`, 400 tên trang lạ |

`GET /page/blog/:slug` (G) trả trang bài đã đăng với `og:title` = `<tiêu đề> — GemTrade`, mô tả = tóm tắt, thân đã lọc và cảnh báo BR-158; chưa đăng → problem+json `404 BLOG_POST_NOT_FOUND` (không có trang HTML 404). Cache `public, max-age=60`.

Caddy chuyển `/` → `/api/v1/page/home`, `/news`, `/market`, `/blog` và `/blog/*` → `/api/v1/page{path}` (`/blog/` và `/blog/a/b` nhận 404 của API); React thay đoạn HTML tĩnh khi mount (xem `01-overview.md`).

### Bộ lọc cổ phiếu — Screener (`apps/api/src/screener/routes.ts`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /screener/fields` | G | | 200 `{fields: ScreenerFieldInfo[]}` (33 trường: 27 số, 4 enum, 2 boolean) | |
| `GET /screener/presets` | G | | 200 `{presets[]}` (3 bộ lọc mẫu: `value`, `growth`, `momentum`) | |
| `POST /screener/run` | G | `ScreenQuery` (`conditions[]`, `sort?`, `columns?`, `limit?`, `offset?`) | 200 `ScreenResult` (`asOf`, `total`, `offset`, `limit`, `rows[]`) | 400 `VALIDATION_FAILED`, 503 `SCREENER_SNAPSHOT_MISSING` |
| `POST /screener/export.csv` | V (BR-85 "đã đăng nhập" hiểu là phiên đã xác thực email, như mọi route tài khoản) | `ScreenQuery` (bỏ qua `limit`/`offset`, tối đa `SCREEN_EXPORT_MAX_ROWS = 2000` dòng) | 200 CSV RFC 4180 có UTF-8 BOM (`Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="screener-<asOf>.csv"`) | 400, 401, 403, 503 `SCREENER_SNAPSHOT_MISSING` |
| `POST /screener/derivatives` | G | `DerivativeScreenQuery` (`kind: "cw"` kèm tuỳ chọn `underlying`, `maturityFrom`, `maturityTo`, `moneyness` ∈ `itm\|otm`; hoặc `kind: "future"` kèm tuỳ chọn `underlying`, `maturityFrom`, `maturityTo` lọc theo `last_trading_date`) | 200 `{rows: DerivativeScreenRow[]}` (chỉ hợp đồng còn hạn `last_trading_date >= hôm nay` VN; giá cơ sở của CW lấy `latest_prices` chỉ khi ngày VN của `ts` ≥ ngày nến `ohlcv_1d` mới nhất, ngược lại lấy giá đóng cửa ngày) | 400 `VALIDATION_FAILED` |
| `GET /screener/saved` | V | | 200 `SavedScreenList` (`{screens[]}`, sắp `updated_at DESC, id DESC`; dòng có `query` không còn khớp `screenQuerySchema` trả `query: null` và `invalidReason`) | 401, 403 |
| `POST /screener/saved` | V | `SavedScreenWrite` (`name` 1–80 cắt khoảng trắng, `query: ScreenQuery`, `notifyOnChange` mặc định `false`) | 201 `SavedScreen` | 400 `VALIDATION_FAILED`, 401, 403, 409 `SCREEN_LIMIT_REACHED`/`SCREEN_NAME_TAKEN` |
| `GET /screener/saved/:id` | V | | 200 `SavedScreen` (chỉ sở hữu; `query: null` + `invalidReason` nếu `query` lưu không còn hợp lệ) | 400, 401, 403, 404 `NOT_FOUND` |
| `PUT /screener/saved/:id` | V | `SavedScreenWrite` | 200 `SavedScreen` (chỉ sở hữu) | 400, 401, 403, 404 `NOT_FOUND`, 409 `SCREEN_NAME_TAKEN` |
| `DELETE /screener/saved/:id` | V | | 204 (chỉ sở hữu; vẫn xoá được dòng có `query` không hợp lệ) | 400, 401, 403, 404 `NOT_FOUND` |
| `POST /screener/saved/:id/run` | V | | 200 `ScreenResult` (chạy `query` đã lưu, cùng phản hồi `/screener/run`) | 400, 401, 403, 404 `NOT_FOUND`, 422 `SCREEN_QUERY_INVALID`, 503 `SCREENER_SNAPSHOT_MISSING` |

Chi tiết screener: giới hạn `SCREEN_MAX_CONDITIONS = 10` và `SAVED_SCREENS_MAX = 20` mỗi tài khoản (BR-83; chặn trong giao dịch bằng `SELECT ... FOR UPDATE` trên hàng `users` ở `apps/api/src/screener/saved-screens.ts`, tên duy nhất theo `(user_id, name)`), `SCREEN_PAGE_MAX = 200`, `SCREEN_PAGE_DEFAULT = 50`, `SCREEN_EXPORT_MAX_ROWS = 2000`. Khi đọc `saved_screens`, `toSavedScreen` (`apps/api/src/screener/saved-screens.ts`) dùng `screenQuerySchema.safeParse`: nếu `query` đã lưu không còn khớp lược đồ hiện tại thì `GET /screener/saved` và `GET /screener/saved/:id` trả `200` với `query: null` và `invalidReason` (chuỗi mô tả lỗi đầu tiên), `POST /screener/saved/:id/run` trả `422 SCREEN_QUERY_INVALID`, còn `DELETE /screener/saved/:id` vẫn xoá bình thường. Phân trang dùng `offset` (ngoại lệ có chủ đích so với phân trang cursor vì vũ trụ ~1.600 mã `stock`/`etf` và cho phép sắp xếp theo trường bất kỳ; luôn sắp `NULLS LAST, symbol ASC`). Nguồn dữ liệu `liveSnapshotSource` (`packages/screener/src/live-source.ts`, BR-81) join `gold.screener_snapshot` với `public.instruments` và `public.latest_prices`: dùng `lp.close / 10^price_scale` (`priceSource = "live"`) khi ngày VN của `lp.ts` (`AT TIME ZONE 'Asia/Ho_Chi_Minh'`) lớn hơn `s.price_date`, ngược lại dùng `s.price` (`"eod"`), và tính lại 15 trường phụ thuộc giá lúc truy vấn (`market_cap`, `pe`, `pb`, `dividend_yield`, `price`, `price_vs_sma{20,50,200}`, `price_vs_bb_{upper,lower}`, `change_{1w,1m,3m}`, `from_{high,low}_52w`). Nguồn lịch sử `historySnapshotSource` (`packages/screener/src/history-source.ts`, BR-84) đọc `gold.screener_snapshot_history WHERE as_of = $1` với `price_used = price`, `price_source = 'eod'` (không join `latest_prices`), dùng bởi `runScreenOnHistory` và `listHistoryDates` (`packages/screener/src/history-queries.ts`). Theo BR-82, `applicableExpression` (`packages/screener/src/fields.ts`) trả `NULL` cho trường không áp dụng theo `company_type` (vd. `gross_margin` chỉ áp dụng cho `normal`) và mọi điều kiện trên giá trị `NULL` đều loại dòng đó. CW/HĐTL tách khỏi vũ trụ cổ phiếu/ETF (BR-80) qua `/screener/derivatives`.

### Hiệu suất danh mục (`apps/api/src/performance/routes.ts`, hook `requireVerifiedUser`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /performance` | V | `PerformanceQuery`: `account` ∈ `PERFORMANCE_ACCOUNTS` (`base\|derivatives\|combined`, mặc định `base`), `range` ∈ `PERFORMANCE_RANGES` (`1w\|1m\|3m\|6m\|ytd\|1y\|all`, mặc định `1m`), `benchmark` ∈ `BENCHMARK_SYMBOLS` (`VNINDEX\|VN30\|HNXINDEX`, mặc định `VNINDEX`), `accountId?` (UUID): khi có, chỉ lấy NAV của đúng tài khoản đó, kể cả tài khoản thi đấu, và bỏ qua lọc `account`. Tài khoản phải thuộc người gọi; tài khoản của người khác trả chuỗi rỗng | 200 `PerformanceResult` (`currency`, `range`, `from`, `to`, `series[]` chuẩn hoá gốc 100 theo ngày đầu cửa sổ, `metrics`: `PerformanceMetrics` theo BR-90; tài khoản thi đấu quốc tế trả thêm `season {market, currency, benchmarkSymbol, navMinor, dailyPnlMinor, cashMinor, positionsMinor}` với chỉ số của sàn thay cho `benchmark`, BR-199) | 400 `VALIDATION_FAILED`, 401, 403, 503 `PERFORMANCE_DATA_MISSING` |

Chi tiết hiệu suất (`apps/api/src/performance/queries.ts`, `getUserPerformance`): đọc các dòng `public.portfolio_nav_daily` theo từng tài khoản (`ORDER BY n.date ASC, n.account_id ASC`) của tài khoản `status = 'active'` và `purpose = 'personal'` thuộc người dùng rồi gộp qua `combineAccountNavRows` — với `account = "combined"`, nếu một tài khoản đã có dữ liệu NAV bị thiếu dòng ở một ngày sau đó thì `nav` gần nhất của tài khoản đó được chuyển tiếp (carry-forward) với `net_flow = 0`, còn tài khoản chưa bắt đầu chuỗi NAV không được tính vào các ngày trước đó. Sau đó cắt cửa sổ theo `range` tính từ ngày NAV mới nhất, ghép `gold.benchmark_daily` theo `benchmark`, chuẩn hoá đường danh mục (TWR) và đường benchmark về gốc `100` tại ngày đầu cửa sổ, và gọi `computeMetrics` (`@gemtrade/trading-core`) với `RISK_FREE_RATE_ANNUAL = 0.05` (⚠ cấu hình được sau). Chưa có dòng NAV trả `200` với `series: []` và mọi trường `metrics` bằng `null` (vẫn kiểm sự tồn tại của `gold.benchmark_daily`, thiếu bảng Postgres `42P01` ném `PerformanceDataMissingError` → `503 PERFORMANCE_DATA_MISSING`).

Tài khoản quốc tế (F-31, BR-198): `account = "international"` (hoặc `accountId` thuộc tài khoản `kind = international` của người gọi, xác định bởi `isInternationalScope` trong `apps/api/src/performance/international.ts`) đọc NAV USD cent (`currency = "USD"`), benchmark luôn là `GSPC.US` đọc từ `ohlcv_1d` (`fetchSp500Bars`, chuẩn hoá về 100, không cần `gold.benchmark_daily`) và trả thêm khối `international` (`benchmarkNote = "S&P 500 tính bằng USD"`, `navUsdCents`, `dailyPnlUsdCents`, `allocationByMarket`, `allocationByCurrency` tính từ ví quy đổi bằng `walletValueUsdCents` và vị thế theo giá đóng cửa mới nhất). Mỗi dòng NAV ngày D được định giá theo phiên Mỹ gần nhất trước D: chuỗi, lãi/lỗ ngày và metrics chỉ dùng một điểm cho mỗi phiên (dòng đầu tiên sau phiên), ghép với đóng cửa `GSPC.US` của đúng phiên đó (`alignToUsSessions`). Tài khoản VN không có khối này.

### Bảng điều khiển — Dashboard (`apps/api/src/dashboard/routes.ts`, hook `requireVerifiedUser`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /dashboard/layout` | V | | 200 `DashboardLayout` (đọc `user_settings.dashboard_layout`, chưa có dòng trả `DEFAULT_DASHBOARD_LAYOUT`) | 401, 403 |
| `PUT /dashboard/layout` | V | `DashboardLayout` (`dashboardLayoutSchema`: danh sách `widgets[]` gồm `id`, `x`, `y`, `w`, `h`, không trùng `id`, `x + w <= 12`) | 200 `DashboardLayout` (upsert `public.user_settings` với `updated_at = clock()`) | 400 `VALIDATION_FAILED`, 401, 403 |

### Backtest (`apps/api/src/backtest/routes.ts`, hook `requireVerifiedUser`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `POST /backtests` | V | `BacktestSpec` (`universe` discriminated union `symbol\|watchlist\|screen`, `from`/`to` ≤ 10 năm, `timeframe = "1D"`, `entry` 1..3 điều kiện AND, `exit` 0..3 điều kiện OR, `takeProfitPct?`, `stopLossPct?`, `maxHoldDays?`, `positionPctNav`, `maxPositions`, `initialCash`, `benchmark`) | 202 `BacktestCreateResponse` (`{ id, status: "queued", resolvedSymbolsCount, warnings, createdAt }`) | 400 `VALIDATION_FAILED` / `BACKTEST_EMPTY_UNIVERSE`, 401, 403, 404 `NOT_FOUND`, 422 `SCREEN_QUERY_INVALID`, 429 `BACKTEST_DAILY_LIMIT`, 503 `SCREENER_SNAPSHOT_MISSING` |
| `GET /backtests` | V | | 200 `BacktestRunList` (20 bản gần nhất của người dùng kèm trạng thái và tóm tắt `metrics`) | 401, 403 |
| `GET /backtests/:id` | V | | 200 `BacktestRunDetail` (`spec`, `resolvedSymbols`, `warnings`, `status`, `result` nếu đã xong, và chuỗi `disclaimer = BACKTEST_DISCLAIMER` theo BR-106) | 400, 401, 403, 404 `NOT_FOUND` |

Chi tiết backtest (`apps/api/src/backtest/{resolve-universe,queries}.ts`): kiểm tra giới hạn 10 lần chạy/ngày VN (`BACKTEST_DAILY_RUNS = 10`, BR-105) trong giao dịch khoá `SELECT ... FOR UPDATE` trên `users`. Phân giải vũ trụ (`resolveBacktestUniverse`) chỉ nhận `instruments.kind IN ('stock', 'etf')` (BR-107), watchlist/screen thuộc người khác trả `404`; với `screen`, ưu tiên chạy `runScreenOnHistory` tại ngày `from` trong `gold.screener_snapshot_history`, nếu chưa có ngày đó thì chạy snapshot hiện tại và gắn warning `"survivorship_bias"`; vượt `BACKTEST_MAX_SYMBOLS = 100` thì cắt 100 mã đầu theo `market_cap DESC` và gắn warning `"universe_truncated"`; vũ trụ rỗng trả `400 BACKTEST_EMPTY_UNIVERSE`.

### Mùa thi đấu & bảng xếp hạng mùa (`apps/api/src/seasons/routes.ts`, `apps/api/src/seasons/standings.ts`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /seasons` | G | `market?` ∈ `SEASON_MARKETS` | 200 `SeasonList` (`{ seasons[] }`, có `status` suy ra bởi `seasonStatus`) | |
| `GET /seasons/:id` | G | | 200 `Season` | 404 `NOT_FOUND` |
| `POST /seasons/:id/entries` | V | | 201 `MeSeasonEntry` (tạo tài khoản thi đấu qua `createCompetitionAccount` và `season_entries` trong cùng transaction; chỉ khi `upcoming`, BR-92/95) | 401, 403, 404 `NOT_FOUND`, 409 `SEASON_REGISTRATION_CLOSED`/`SEASON_ALREADY_JOINED` |
| `GET /seasons/:id/standings` | G (có phiên trả thêm `me`) | | 200 `SeasonStandingsResponse` (`asOf`, `standings[]`, `me`; mỗi dòng `StandingRow` chỉ gồm `rank`, `nickname`, `twr`, `maxDrawdown`, `fillCount`, `eligible` — không có `user_id`, email, vị thế hay mã; dòng của người dùng đã bị xoá cứng hiện `nickname` = `DELETED_USER_NICKNAME` "Người dùng đã xóa", BR-05). Header `Vary: Cookie`, `Cache-Control: public, max-age=300` (khách) hoặc `private, no-store` (đã đăng nhập) | 404 `NOT_FOUND` |
| `GET /seasons/:id/standings/:rank/orders` | G | `rank` ∈ `1..TOP_PUBLIC_RANKS` (10) | 200 `PublicSeasonOrdersResponse` (`{ seasonId, rank, orders[] }`, chỉ khi mùa `finished` và `1 <= rank <= 10`, BR-94) | 404 `NOT_FOUND` |
| `GET /me/seasons` | A | | 200 `MeSeasonsResponse` (`{ entries[] }` gồm `accountId`, `seasonStatus`, `disqualifiedReason`) | 401 `UNAUTHENTICATED` |

### Quản trị mùa thi đấu (`apps/api/src/seasons/admin-routes.ts`, hook `requireAdmin`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `POST /admin/seasons` | Admin | `SeasonWrite` (`market` mặc định `vn`, `name` 1..80, `startsOn`, `endsOn > startsOn`, `accountKind`: `base`/`derivatives` cho VN, `international` cho sàn khác, `initialCash > 0` theo đơn vị nhỏ nhất của đồng tiền sàn, `rules?`; `startsOn` phải sau hôm nay theo múi giờ sàn) | 201 `Season` | 400, 401, 403 `FORBIDDEN` |
| `PUT /admin/seasons/:id` | Admin | `SeasonWrite` (chỉ khi `upcoming`; khi đã có thí sinh đăng ký không được đổi `market`, `accountKind` hay `initialCash`) | 200 `Season` | 400, 401, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `SEASON_LOCKED` |
| `POST /admin/seasons/:id/cancel` | Admin | (chỉ khi `upcoming`) | 200 `Season` (đặt `cancelled_at`) | 401, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `SEASON_LOCKED` |
| `POST /admin/seasons/:id/disqualify` | Admin | `DisqualifyRequest` (`userId`, `reason` 1..300) | 200 `MeSeasonEntry` (đặt `season_entries.status = 'disqualified'`, đóng băng `paper_accounts.status = 'frozen'`, huỷ mọi lệnh đang mở của tài khoản đó (`closeOrder`, nhả tiền giữ), và tính lại thứ hạng trên snapshot `season_standings` mới nhất, BR-95) | 400, 401, 403 `FORBIDDEN`, 404 `NOT_FOUND` |
| `GET /admin/seasons/:id/entries` | Admin | | 200 `AdminSeasonEntriesResponse` (`{ entries[] }` gồm `userId`, `email`, `nickname`, `accountId`, `status`, `disqualifiedReason`) | 401, 403 `FORBIDDEN`, 404 `NOT_FOUND` |

### Cài đặt cá nhân & bảng xếp hạng thường trực (`apps/api/src/settings/routes.ts`, `apps/api/src/leaderboard/routes.ts`)

| Route | Auth | Thân / Tham số | Thành công | Lỗi chính |
|---|---|---|---|---|
| `GET /me/settings` | A | | 200 `UserSettings` (`{ publicPerformance, startPage, boardColumns, onboardingDone }`, mặc định `false`, `dashboard`, `null`, `false`) | 401 `UNAUTHENTICATED` |
| `PUT /me/settings` | V | `UpdateUserSettings` (mọi trường tuỳ chọn từ S14: `publicPerformance?`, `startPage?`, `boardColumns?` (`{ order, hidden }`, `symbol` phải đứng đầu và không ẩn, nếu không `400`), `onboardingDone?`; trường thiếu giữ giá trị cũ, BR-118; chỉ tăng `lb:gen` khi gửi `publicPerformance`) | 200 `UserSettings` (upsert `user_settings` giữ nguyên `dashboard_layout`, tăng thế hệ `lb:gen` và xoá cache Valkey `ALL_LEADERBOARD_CACHE_KEYS` qua `bumpLeaderboardGeneration`) | 400, 401, 403 |
| `GET /leaderboard` | G | `LeaderboardQuery`: `range` ∈ `1m\|3m` (mặc định `1m`), `kind` ∈ `base\|derivatives` (mặc định `base`) | 200 `LeaderboardResponse` (`{ range, kind, asOf, rows[] }`, tối đa 100 dòng `LeaderboardRow`: `rank`, `nickname`, `twr`, `maxDrawdown`). Header `Cache-Control: no-cache` | 400 `VALIDATION_FAILED` |

Chi tiết bảng xếp hạng thường trực (`apps/api/src/leaderboard/queries.ts`, BR-96): `computeLeaderboard` chỉ lấy tài khoản `paper_accounts.purpose = 'personal'`, `status = 'active'`, `kind = kind` của người dùng chưa bị xoá (`users.deleted_at IS NULL`) bật `user_settings.public_performance = true`. Cửa sổ tính `startDate` lùi 30 ngày (`1m`) hoặc 90 ngày (`3m`) lịch trước ngày NAV mới nhất `asOf`: tài khoản cần có điểm neo `portfolio_nav_daily` tại ngày `<= startDate` với `twr_index > 0` và ít nhất 1 phiên trong `(startDate, asOf]`; `twr = endTwrIndex / startTwrIndex - 1`, `maxDrawdown` tính trên chuỗi `twr_index`, sắp xếp TWR giảm dần → `maxDrawdown` tăng dần → `userId` tăng dần. Kết quả được cache 5 phút (`LEADERBOARD_CACHE_TTL_SECONDS = 300`) trên Valkey theo khoá `lb:{kind}:{range}` (`leaderboardCacheKey`) kèm kiểm tra thế hệ `lb:gen` nguyên tử (`writeLeaderboardCacheIfCurrent`) để tránh ghi đè dữ liệu cũ sau khi opt-out; `PUT /me/settings`, `PATCH /me` và `DELETE /account` gọi `bumpLeaderboardGeneration` tăng `lb:gen` và xoá cả 4 khoá `ALL_LEADERBOARD_CACHE_KEYS`.

## 3. Mã lỗi problem+json

Danh sách đóng `problemCodeSchema` (`packages/contracts/src/market.ts`); phát từ `apps/api/src/problem.ts` (`toProblem`) và route. Mã đã lộ ra client là hợp đồng: không đổi tên, chỉ thêm.

| Mã | HTTP | Nguồn |
|---|---|---|
| `VALIDATION_FAILED` | 400 (hoặc 4xx khác do Fastify) | validate schema, `If-Match` sai dạng, tham số `bars`/`quotes` |
| `INSTRUMENT_NOT_FOUND` | 404 | `InstrumentNotFound` (`/bars`, `/instruments/:symbol`) |
| `MARKET_NOT_FOUND` | 404 | `GET /market/:market/*` với thị trường không có trang |
| `NOT_FOUND` | 404 | route lạ; watchlist không thuộc tài khoản |
| `INTERNAL` | 500 | lỗi không lường trước (chi tiết ở log API) |
| `ORIGIN_MISMATCH` | 403 | `origin-guard.ts` |
| `UNAUTHENTICATED` | 401 | `requireAuth` |
| `EMAIL_NOT_VERIFIED` | 403 | `requireVerifiedUser` |
| `EMAIL_TAKEN` | 409 | `/register` |
| `EMAIL_ALREADY_VERIFIED` | 409 | `/resend-verification` |
| `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_COMMON` | 422 | `/register`, `/reset-password` |
| `INVALID_CREDENTIALS` | 401 | `/login` |
| `INVALID_PASSWORD` | 403 | `DELETE /account` |
| `LOGIN_LOCKED` | 429 | `/login` |
| `ACCOUNT_DELETE_LOCKED` | 429 | `DELETE /account` |
| `RESEND_TOO_SOON` | 429 | `/resend-verification` |
| `TOKEN_INVALID` | 400 | `/verify-email`, `/reset-password` |
| `TOKEN_USED`, `TOKEN_EXPIRED` | 410 | như trên |
| `NICKNAME_CHANGE_TOO_SOON` | 429 | `PATCH /me` |
| `SESSION_NOT_FOUND` | 404 | `DELETE /sessions/:id` |
| `WATCHLIST_LIMIT` | 422 | `POST /watchlists` |
| `UNKNOWN_SYMBOL` | 422 | ghi watchlist |
| `PRECONDITION_REQUIRED` | 428 | thiếu `If-Match` |
| `WATCHLIST_VERSION_CONFLICT` | 412 | `VersionConflictError`, kèm `currentVersion` |
| `BLOG_POST_NOT_FOUND` | 404 | bài không tồn tại hoặc chưa đăng (công khai, SEO, admin) |
| `BLOG_SLUG_TAKEN` | 409 | `slug` đã có bài khác |
| `BLOG_POST_NOT_DRAFT` | 409 | xoá bài không ở trạng thái nháp |
| `BLOG_UNKNOWN_SYMBOL` | 422 | gắn mã không có trong `instruments` |
| `BLOG_IMAGE_TYPE` | 415 | ảnh không phải JPEG/PNG/WebP hoặc magic bytes lệch `Content-Type` |
| `BLOG_IMAGE_TOO_LARGE` | 413 | ảnh > 2 MiB (BR-157) |
| `BLOG_IMAGE_NOT_FOUND` | 404 / 422 | `GET /blog/images/:id` không có; `coverImageId` không tồn tại khi lưu bài |
| `BLOG_AUTHOR_BLOCKED` | 403 | người viết bị admin chặn (BR-212) |
| `BLOG_AUTHOR_NOT_FOUND` | 404 | `publicId` không có, hoặc không còn bài công khai |
| `BLOG_POST_LIMIT`, `BLOG_IMAGE_LIMIT`, `BLOG_COMMENT_LIMIT` | 429 | hết 3 bài mới, 20 ảnh, 30 bình luận trong ngày VN (BR-207, BR-210) |
| `BLOG_POST_EMPTY` | 422 | đăng bài chưa có nội dung |
| `BLOG_POST_MODERATED` | 409 | sửa hoặc đăng lại bài đã bị ẩn/gỡ (BR-212) |
| `BLOG_OWN_CONTENT` | 409 | tự thích hoặc tự báo cáo |
| `BLOG_COMMENT_NOT_FOUND` | 404 | bình luận không có, không thuộc quyền, hoặc trả lời quá một cấp |
| `BLOG_COMMENT_EDIT_EXPIRED` | 409 | quá 15 phút (BR-210) |
| `BLOG_ALREADY_REPORTED` | 409 | đã báo cáo nội dung này (BR-211) |
| `FOREIGN_TOO_MANY_SYMBOLS` | 400 | `GET /market/foreign/latest` quá 100 mã |
| `FUNDAMENTALS_NOT_FOUND` | 404 | `/fundamentals/:symbol/*` cho mã chưa có dữ liệu |
| `CHART_LAYOUT_NOT_FOUND` | 404 | `GET /chart-layouts/:symbol` chưa có bản lưu |
| `CHART_LAYOUT_VERSION_CONFLICT` | 412 | `PUT /chart-layouts/:symbol` với `If-Match` cũ |
| `CHART_DRAWING_SYMBOL_LIMIT` | 422 | quá 50 mã có hình vẽ (BR-111) |
| `ORDER_NOT_REPLACEABLE` | 409 | đổi giá lệnh không phải LO đang chờ hoặc đã khớp một phần |
| `ORDER_REPLACE_UNSUPPORTED` | 422 | đổi giá lệnh trên tài khoản quốc tế (chỉ hỗ trợ cơ sở và phái sinh) |
| `EXPORT_DAILY_LIMIT` | 429 | quá 10 lượt xuất CSV / ngày VN (BR-142) |
| `ORDER_SESSION_CLOSED`, `ORDER_TYPE_PHASE_MISMATCH`, `ORDER_PRICE_TICK_INVALID`, `ORDER_PRICE_OUT_OF_BAND`, `ORDER_QUANTITY_LOT_INVALID`, `ORDER_CASH_INSUFFICIENT`, `ORDER_POSITION_INSUFFICIENT`, `ORDER_MARGIN_INSUFFICIENT`, `ORDER_TYPE_NOT_SUPPORTED`, `ORDER_CONTRACT_UNRESOLVED`, `ORDER_INSTRUMENT_NOT_TRADABLE`, `ORDER_PRICE_LIMITS_UNAVAILABLE` | 422 | kiểm tra đặt lệnh (`placeOrder`) |
| `ACCOUNT_RESET_TOO_SOON` | 429 | đặt lại tài khoản trong vòng 7 ngày |
| `ORDER_MARKET_DEGRADED` | 422 | thị trường của mã ở chế độ suy giảm (BR-176; EU/JP đọc `market:{m}:*` qua `readMarketStatus`, chỉ thị trường đó bị chặn). Mỹ: `market:us:status = degraded`, hoặc trong phiên `market:us:last_ok` cũ ≥ 30 phút hoặc thiếu sau giờ mở cửa + 30 phút (`readUsMarketStatus` trong `apps/api/src/market/freshness.ts`, dùng `deriveMarketStatus`), nên `us-ingestor` chết cũng bị chặn |
| `ORDER_PRICE_LOST` | 422 | mã Mỹ ở trạng thái `lost` (`fresh:{sym}.class`), hoặc MKT không có `latest_prices.close` (BR-175) |
| `ORDER_INSTRUMENT_OUT_OF_BASKET` | 422 | mua mã đã rời `US_UNIVERSE` (BR-171) |
| `INSTRUMENT_MARKET_UNSUPPORTED` | 422 | tính năng chỉ VN nhận mã Mỹ, lệnh sai thị trường tài khoản, hoặc `/bars` `1m`/`5m` của mã Mỹ trễ |
| `ACCOUNT_INTERNATIONAL_EXISTS` | 409 | đã có tài khoản quốc tế đang hoạt động |
| `FX_ORDER_NOT_FOUND` | 404 | huỷ lệnh đổi tiền không thuộc người gọi |
| `FX_ORDER_NOT_PENDING` | 409 | huỷ lệnh đổi tiền không còn `pending` |
| `FX_SAME_CURRENCY` | 422 | `from = to` |
| `FX_CASH_INSUFFICIENT` | 422 | ví nguồn không đủ tiền khả dụng |
| `JOB_ALREADY_RUNNING` | 409 | job EOD trùng lịch trên worker (`POST /internal/jobs/:name`) |
| `ORDER_STATUS_NOT_CANCELLABLE`, `ORDER_IDEMPOTENCY_KEY_REUSED`, `ACCOUNT_STATUS_INACTIVE` | 409 | hủy lệnh, trùng `clientOrderId`, tài khoản không hoạt động |
| `ACCOUNT_LOCK_TIMEOUT` | 503 | hết thời gian chờ khóa hàng `paper_accounts` (`lock_timeout = 5s`) |
| `ALERT_CONDITION_INVALID` | 400 | `AlertConditionInvalidError`, kèm `issues` (`POST /alerts`) |
| `ALERT_NOT_FOUND` | 404 | cảnh báo không tồn tại hoặc thuộc tài khoản khác |
| `ALERT_EXPIRED`, `ALERT_STATUS_CONFLICT` | 409 | bật lại cảnh báo đã hết hạn hoặc ở trạng thái kết thúc (`PATCH /alerts/:id`) |
| `ALERT_LIMIT`, `ALERT_INSTRUMENT_INACTIVE` | 422 (và 409 khi `PATCH` cảnh báo `instrument_inactive`) | quá 50 cảnh báo hoạt động hoặc mã không ở trạng thái `listed` |
| `SCREENER_SNAPSHOT_MISSING` | 503 | bảng `gold.screener_snapshot` chưa tồn tại hoặc rỗng (`POST /screener/run`, `POST /screener/export.csv`, `POST /screener/saved/:id/run`, `POST /backtests` với `universe.kind = "screen"`) |
| `BACKTEST_DAILY_LIMIT` | 429 | vượt 10 lần chạy backtest trong ngày VN (`POST /backtests`, BR-105) |
| `BACKTEST_EMPTY_UNIVERSE` | 400 | vũ trụ backtest sau lọc `stock`/`etf` không còn mã nào (`POST /backtests`, BR-103/BR-107) |
| `SCREEN_LIMIT_REACHED` | 409 | vượt `SAVED_SCREENS_MAX` (20) bộ lọc đã lưu trên mỗi tài khoản (`POST /screener/saved`) |
| `SCREEN_NAME_TAKEN` | 409 | trùng tên bộ lọc đã lưu trong cùng tài khoản (`POST /screener/saved`, `PUT /screener/saved/:id`) |
| `SCREEN_QUERY_INVALID` | 422 | `saved_screens.query` đã lưu không còn khớp `screenQuerySchema` (`POST /screener/saved/:id/run`, `POST /backtests` với `universe.kind = "screen"`) |
| `PERFORMANCE_DATA_MISSING` | 503 | bảng `gold.benchmark_daily` chưa tồn tại (`GET /performance`) |
| `FORBIDDEN` | 403 | `requireAdmin` từ chối người dùng không phải `role = "admin"` (`/admin/seasons*`) |
| `RATE_LIMITED` | 429 | `registerRateLimit` (`apps/api/src/rate-limit/plugin.ts`), kèm header `Retry-After` (số nguyên dương tính bằng giây) |
| `ACCOUNT_NOT_RESETTABLE` | 409 | từ chối đặt lại tài khoản thi đấu (`POST /accounts/:accountId/reset`, BR-92) |
| `SEASON_ALREADY_JOINED` | 409 | người dùng đã tham gia mùa thi đấu (`POST /seasons/:id/entries`, BR-95) |
| `SEASON_REGISTRATION_CLOSED` | 409 | mùa thi đấu không còn ở trạng thái `upcoming` khi đăng ký (`POST /seasons/:id/entries`, BR-92) |
| `SEASON_NOT_RUNNING` | 409 | đặt lệnh trên tài khoản thi đấu khi mùa không ở trạng thái `running` (`POST /accounts/:accountId/orders`) |
| `CONDITIONAL_LIMIT_REACHED` | 422 | đã có 50 lệnh điều kiện đang chờ (BR-137) |
| `CONDITIONAL_ACCOUNT_KIND` | 422 | lệnh điều kiện / chân thoát trên tài khoản quốc tế, hoặc `exits` trên lệnh bán tài khoản cơ sở |
| `CONDITIONAL_POSITION_INSUFFICIENT` | 422 | cơ sở: `qty_available + qty_pending < quantity` (BR-139); phái sinh: không có vị thế mở hoặc `quantity > |net_qty|` |
| `CONDITIONAL_POSITION_CLOSED` | 422 | vị thế HĐTL đã đóng, đảo chiều, hoặc đã có lệnh đóng đang mở phủ hết vị thế khi kích hoạt lệnh điều kiện (reduce-only) |
| `CONDITIONAL_TICK_SIZE` | 422 | giá kích hoạt hoặc giá đặt lệch bước giá |
| `CONDITIONAL_OCO_ORDER` | 422 | OCO sai thứ tự theo chiều (`sell`: cắt lỗ phải < chốt lời; `buy`: cắt lỗ phải > chốt lời) |
| `CONDITIONAL_NOT_ACTIVE` | 409 | hủy lệnh điều kiện không còn `active` |
| `CALENDAR_RANGE_INVALID` | 422 | `GET /calendar/events` có `to < from` hoặc dài hơn 62 ngày |
| `NEWS_CURSOR_INVALID` | 422 | `GET /news` với `cursor` không do API cấp |
| `NEWS_SOURCE_NOT_FOUND` | 404 | `PATCH /admin/news/sources/:id` với nguồn không tồn tại |
| `NEWS_TAG_NOT_FOUND` | 404 | `DELETE /admin/news/:id/symbols/:symbol` khi tin không gắn mã đó |
| `NEWS_ALIAS_NOT_FOUND` | 404 | `PATCH /admin/news/aliases/:symbol/:alias` với tên không tồn tại |
| `SEASON_LOCKED` | 409 | sửa hoặc huỷ mùa thi đấu không còn ở trạng thái `upcoming`, hoặc đổi sàn/loại tài khoản/vốn khi đã có người đăng ký (`PUT /admin/seasons/:id`, `POST /admin/seasons/:id/cancel`) |
| `SEASON_MARKET_MISMATCH` | 422 | tài khoản thi đấu đặt mã ngoài sàn của mùa, hoặc mã niêm yết bằng đồng tiền khác (`CPG.L`, `IHG.L`, `MTLN.L`), BR-199 (`POST /accounts/:accountId/orders`) |

Web ánh xạ mã sang thông điệp tại `apps/web/src/auth/error-messages.ts`; `ApiClient` mã hoá phản hồi không phải problem là `INTERNAL` (`apps/web/src/api/client.ts`).

## 4. Cookie phiên và CSRF

- Cookie `gt_session` (`SESSION_COOKIE`, `auth/session.ts`): `httpOnly`, `sameSite=lax`, `path=/`, `secure` khi `NODE_ENV=production`, `maxAge` 34.560.000 s (400 ngày; hạn thật 30 ngày không hoạt động do server áp). Giá trị là token ngẫu nhiên 32 byte base64url; DB chỉ giữ sha256 (`sessions.token_hash`).
- Mỗi request: hook `onRequest` giải phiên (`resolveSession`), cập nhật `last_seen_at` tối đa mỗi 60 s, xoá hàng phiên hết hạn hoặc của user đã xoá, và xoá cookie nếu token không hợp lệ. `request.auth` là `null` với khách.
- **CSRF**: mọi `POST/PUT/PATCH/DELETE` phải có header `Origin` đúng bằng `APP_ORIGIN`, ngược lại `403 ORIGIN_MISMATCH` (`auth/origin-guard.ts`). Request `GET` không bị kiểm.

## 5. WebSocket `/ws`

Đăng ký ở `apps/api/src/ws/gateway.ts` (`registerGateway`), một route `GET /ws` (nâng cấp WebSocket, `perMessageDeflate: false`). Web gọi `/ws?v=1` nhưng **server không đọc tham số `v`**.

**Kết nối**: kiểm trong hook `preValidation` trước khi nâng cấp (`ws/origin-check.ts`, `isWsOriginAllowed`): `Origin` phải bằng đúng `APP_ORIGIN`, sai thì HTTP `403 ORIGIN_MISMATCH` (không còn đóng `1008`). Thiếu `Origin` cũng bị `403`, trừ khi `WS_ALLOW_MISSING_ORIGIN=true` **và** request không có cookie `gt_session`. Khung tối đa **16 KiB** (`WS_MAX_PAYLOAD_BYTES = 16_384`, vượt thì đóng `1009`). Danh tính lấy từ cookie; chỉ người đã xác thực email mới có `userId`. Tối đa **5 kết nối đồng thời** mỗi khoá `user:{userId}` hoặc `ip:{ip}` (`MAX_CONNECTIONS_PER_USER`), vượt thì đóng `1008` "Too many connections"; `ip:{ip}` lấy theo `TRUST_PROXY` (`client-ip.ts`: chỉ tin header khi peer socket là proxy trong danh sách). Lỗi bất ngờ khi xử lý lệnh hoặc `SUBSCRIBE` Valkey thất bại, hay đọc `sys:state` cho `hello` lỗi, đóng `1011` "Internal error" (log `error`, giải phóng slot kết nối, client tự nối lại). Tin client gửi trước `hello` được xếp hàng và xử lý sau `hello`.

**Client → server** (`clientMessageSchema`):

| Frame | Ý nghĩa |
|---|---|
| `{"op":"sub","ch":[...]}` | Đăng ký ≤ 200 kênh mỗi frame |
| `{"op":"unsub","ch":[...]}` | Huỷ |
| `{"op":"ping","t":<ms>}` | Giữ kết nối; trả `pong` |

Kênh hợp lệ (`CHANNEL_PATTERN`): `q:{SYM}`, `bar:{SYM}:1m`, `bar15:{SYM}`, `idx:{CODE}`, `user:{uuid}` (`SYM` `[A-Z0-9:.-]{1,24}` để nhận `BRK.B.US`, `CODE` `[A-Z0-9.-]{1,24}`). `bar15:` chưa có publisher trong gateway: `us-ingestor` phát lên Valkey nhưng `/ws` chưa chuyển tiếp. Frame quote không mang độ tươi; web lấy `freshness` từ REST. Kênh `user:` chỉ nhận khi `{uuid}` bằng `userId` đã xác thực.

**Server → client** (`serverMessageSchema`, trường `t`):

| `t` | Nội dung |
|---|---|
| `hello` | `{sid, server_ts, session, limits:{max_ch: 200}}`, gửi đầu tiên |
| `snap` | `{ch, d}` snapshot ngay sau khi sub (Quote từ `quote:{sym}`, hoặc BarEvent từ `bar1m:{sym}`) |
| `q` | `{ts, d:[[sym, px, chg, chgPct, vol], ...]}` gộp |
| `bar` | `{ch, b:[start,o,h,l,c,v], closed}` |
| `evt` | `{kind, id, version?}` (`watchlist_changed`, `order_changed`, `fx_order_changed`, `notification`, `chart_layout_changed` kèm `version`) |
| `sys` | `{session?}` hoặc `{source_switch?: {from,to}}` từ `sys:session`; phát cho mọi client; `session` chỉ của market `HOSE` |
| `pong` | `{ts}` |
| `err` | `{code: bad_channel \| too_many_channels \| rate_limited, msg?}`; chi tiết ở dưới |

**Kiểm lệnh và `err`** (`GatewayClientSession.handlePayload`): mọi tin, kể cả `ping`, tốn một token trước khi parse. JSON hỏng → `err bad_channel` "Malformed JSON". Lệnh phải qua `clientMessageSchema`: sai (kênh sai dạng, thiếu trường) → một `err bad_channel` "Invalid command", cả lệnh bị từ chối, không echo kênh; `ch` dài hơn 200 → `err too_many_channels`. Với lệnh hợp lệ, kênh bị từ chối theo quyền (`user:` của người khác, vượt trần kênh) thì phần hợp lệ vẫn đăng ký và gửi **một** `err` kèm số lượng và ≤ 5 tên kênh (`ERR_SAMPLE_SIZE`). `err` bị bỏ qua khi bộ đệm gửi > 256 KiB (`ERR_BUFFER_LIMIT_BYTES`).

**Giới hạn và hành vi** (`ws/core/`):

| Hành vi | Giá trị |
|---|---|
| Vòng đẩy | mỗi `DEFAULT_TICK_INTERVAL_MS = 250` ms (`gateway.ts`) |
| Gộp quote/nến đang hình thành | ≤ 1 lần/giây (`FrameBatcher`, `DEFAULT_INTERVAL_MS = 1000`); giữ quote mới nhất mỗi mã; nến đóng không bị giãn 1 s, gửi ở vòng đẩy kế tiếp |
| Số kênh | ≤ 200 mỗi kết nối (`MAX_CHANNELS_PER_CONNECTION`); vượt: `err too_many_channels` |
| Tần suất lệnh | token bucket 20 tin/giây, burst **20** (`rate-limiter.ts`), áp cho mọi tin gồm `ping`; vượt: `err rate_limited`. Web tự giữ ngân sách thấp hơn (10 lệnh/s, xem [06](06-web.md)) |
| Back-pressure | bộ đệm gửi > 1 MiB (1.048.576 B): vòng đẩy không xả khung `q`/`bar` (`skip-market`; `evt`, `sys`, `pong`, `snap` không đi qua đường này nên vẫn gửi); > 4 MiB (4.194.304 B) liên tục 10 s: đóng `4008` |
| Rảnh | 60 s không có tin client (`IDLE_TIMEOUT_MS`): đóng `1000` "Idle timeout" |
| Kiểm lại phiên | mỗi `SESSION_RECHECK_INTERVAL_MS = 300_000` (khi có `ping`/`sub`/vòng đẩy) và ngay khi `sub` kênh `user:`; phiên hết hạn hoặc chưa xác thực thì bỏ kênh `user:` nhưng giữ kênh thị trường |
| Đóng | `beginClose` dọn ngay, `terminate()` nếu sau 1 s socket còn mở |
| Subscriber Valkey | một kết nối dùng chung, ref-count theo kênh (`SUBSCRIBE` khi 0→1, `UNSUBSCRIBE` khi 1→0); luôn sub `sys:session` |
| JSON hỏng | `err bad_channel` "Malformed JSON" |

Khung `evt` chỉ phát khi payload trên `user:{id}` qua `userEventSchema` (`watchlist_changed`, `order_changed`, `fx_order_changed` với `status` ∈ `FX_ORDER_STATUSES`, `notification`, `chart_layout_changed` với `id` = mã và `version`).

## 6. Package contracts

`packages/contracts/src/` (xuất ở `index.ts`):

| File | Nội dung |
|---|---|
| `market.ts` | `timeframeSchema`, `barsQuerySchema`, `barsResponseSchema`, instrument/detail (`cwDetailSchema`, `futureDetailSchema`), `quotesQuerySchema` (`QUOTE_GROUP_PATTERN`, `QUOTES_SYMBOLS_MAX = 2000`), `quotesResponseSchema`, `sessionResponseSchema`, `problemCodeSchema`, `problemSchema` |
| `market-data.ts` | `tickSchema`, `quoteSchema`, `barEventSchema`, `bar1mSchema`, `sessionEventSchema`, `clockEventSchema`, `sourceSwitchEventSchema`, `sysMessageSchema`, `SESSION_PHASES` = `ATO, CONT, BREAK, ATC, CLOSED`, sổ lệnh tối đa 3 mức |
| `ws.ts` | `clientMessageSchema`, `serverMessageSchema`, `channelSchema`, `userEventSchema`, `WS_ERROR_CODES`, `MAX_CHANNELS_PER_CONNECTION = 200` |
| `markets.ts` (S15) | `MARKETS` (`vn`, `us`), `CURRENCIES`, `WALLET_CURRENCIES`, `FRESHNESS_CLASSES`, `MARKET_STATUSES`, `MARKET_CURRENCY`, `MARKET_TIME_ZONE`, `CURRENCY_MINOR_DIGITS`, `MARKET_SUFFIX`, `SYMBOL_MAX_LENGTH = 24`, `marketSymbolSchema`, `splitMarketSymbol` (tách ở dấu chấm cuối), `freshnessSchema`, `marketStatusSchema` |
| `international.ts`, `fx.ts` (S15) | `walletBalanceSchema`, `internationalAccountSchema`, `openInternationalAccountResponseSchema`; `FX_SPREAD_BPS = 10`, `FX_EXPIRY_MINUTES = 60`, `fxOrderCreateSchema`, `fxOrderSchema`, `fxOrderListResponseSchema`, `fxRatesResponseSchema` |
| `auth.ts` | body/response auth; `PASSWORD_MIN_LENGTH = 10`, `PASSWORD_MAX_LENGTH = 128`, `NICKNAME_MIN_LENGTH = 3`, `NICKNAME_MAX_LENGTH = 30`, `USER_ROLES` |
| `watchlist.ts` | `MAX_WATCHLISTS = 10`, `MAX_WATCHLIST_SYMBOLS = 100`, tên 1–50 ký tự, mã duy nhất, viết hoa |
| `indicators.ts` | `INDICATOR_CATALOG`, `INDICATOR_IDS`, `indicatorParamsSchema` (phạm vi tham số, MACD `fast < slow`) |
| `market-rules.ts` | `RULE_SCOPES`, `tickTableSchema`, `ruleSetRecordSchema`, `marketRulesSeedSchema` (`market-rules/seed.json`) |
| `trading.ts` | `ACCOUNT_PURPOSES`, `accountPurposeSchema`, `orderPlaceBodySchema`, `orderSchema`, `orderDetailSchema`, `accountSummarySchema` (gồm `purpose`, `seasonId`), `accountDetailSchema`, `tradeOrderEventSchema`, `BASE_INITIAL_CASH = 1_000_000_000` |
| `internal-jobs.ts` | `INTERNAL_JOB_NAMES` (`settle-t2`, `apply-corporate-actions`, `expire-instruments`, `mark-to-market`, `reconcile-ledger`, `screen-diff`, `expire-conditional-orders`, `calendar-reminders`, `apply-us-corporate-actions`, `apply-eu-corporate-actions`, `apply-tse-corporate-actions`, `purge-deleted-users`), `internalJobNameSchema`, `internalJobRequestSchema` (`{ tradingDate }`), `internalJobResultSchema` |
| `notifications.ts` | `NOTIFICATION_TYPES` (gồm `screen_changed` nhóm `alerts`, `backtest_done` nhóm `system`, `conditional_triggered` / `conditional_rejected` nhóm `orders`, `calendar_event` nhóm `calendar`, `market_degraded` nhóm `orders` (BR-176), `blog_moderated` / `blog_comment` / `blog_reply` nhóm `system` và thuộc `IN_APP_ONLY_TYPES` nên không bao giờ gửi ra kênh ngoài (BR-213) — nhóm `calendar` mặc định tắt ở email/Telegram/Web Push, chỉ bật khi người dùng có hàng `notification_preferences` bật, `isDefaultOffCategory` trong `packages/notification-store/src/settings.ts`), `NOTIFICATION_CATEGORIES`, `NOTIFICATION_CHANNELS`, `CATEGORY_OF`, `notificationTypeSchema`, `notificationSchema`, `notificationListSchema`, `notificationsQuerySchema`, `unreadCountSchema`, `notificationSettingsSchema`, `notificationSettingsUpdateSchema`, `telegramLinkResponseSchema`, `pushKeyResponseSchema`, `pushSubscribeRequestSchema`, `pushUnsubscribeRequestSchema`, `DEFAULT_NOTIFICATIONS_LIMIT = 20`, `MAX_NOTIFICATIONS_LIMIT = 100` |
| `conditional-orders.ts` | `CONDITIONAL_ORDERS_ACTIVE_MAX = 50`, `CONDITIONAL_ORDER_TTL_SESSIONS = 30`, `CONDITIONAL_KINDS`, `CONDITIONAL_STATUSES`, `CONDITIONAL_CANCEL_REASONS`, `conditionalOrderCreateBodySchema`, `conditionalOrderSchema` (gồm `side: orderSideSchema`), `conditionalOrdersResponseSchema`; `trading.ts` thêm `CONDITIONAL_CLIENT_ORDER_PREFIX = "cond-"`, `conditionalLegSchema`, `orderExitsSchema` (`exits` trên `orderPlaceBodySchema`), `exitConditionalOrderIds` trên `orderSchema`; `chart-overlay.ts` có `side` trên `conditionalOrders` |
| `calendar.ts` | `CALENDAR_EVENT_KINDS`, `CALENDAR_SCOPES`, `CALENDAR_MAX_SPAN_DAYS = 62`, `calendarQuerySchema`, `calendarEventSchema`, `calendarEventsResponseSchema`, `calendarSpanDays`, `isCalendarRangeValid` |
| `news.ts` | `NEWS_REGIONS` (`vn`, `us`, `eu`, `jp`), `NEWS_LANGUAGES`, `NEWS_PAGE_LIMIT_DEFAULT = 20`, `NEWS_PAGE_LIMIT_MAX = 50`, `NEWS_RETENTION_DAYS = 90`, `NEWS_REGION_ACTIVE_DAYS = 7`, `newsListQuerySchema`, `newsItemSchema`, `newsListResponseSchema`, `newsRegionsResponseSchema`, `newsSourceSchema`, `newsSourcesResponseSchema`, `newsSourceUpdateSchema` |
| `market-pages.ts` | `PERIOD_KEYS`, `MARKET_BOARD_SORTS`, `MARKET_BOARD_PAGE_SIZE = 50`, `marketOverviewResponseSchema`, `marketBoardQuerySchema`, `marketBoardResponseSchema`, `symbolOverviewResponseSchema` (F-22, F-31) |
| `market-overview.ts` | `TOP_MOVER_MIN_VALUE_VND = 1_000_000_000` (BR-121), `VOLUME_SPIKE_K = 2`, `VOLUME_SPIKE_K_MAX = 10`, `VOLUME_SPIKES_MAX = 20`, `MARKET_GROUPS`, `marketMetaQuerySchema`, `marketMetaResponseSchema`, `volumeSpikesQuerySchema`, `volumeSpikesResponseSchema` |
| `alerts.ts` | `ALERT_OPERATORS`, `ALERT_TIMEFRAMES`, `ALERT_MODES`, `ALERT_STATUSES`, `conditionSchema`, `createAlertRequestSchema`, `updateAlertRequestSchema`, `alertSchema`, `alertListSchema`, `validateCondition`, `isTickPriceCondition`, `ALERTS_CHANGED_CHANNEL`, `ALERT_CHANGE_OPS`, `alertChangeEventSchema` (sinh `AlertChangeEvent` + `channels.json` cho Python) |
| `screener.ts` | `SCREEN_MAX_CONDITIONS = 10`, `SCREEN_PAGE_MAX = 200`, `SCREEN_PAGE_DEFAULT = 50`, `SCREEN_EXPORT_MAX_ROWS = 2000`, `SAVED_SCREENS_MAX = 20`, `SCREENER_NUMERIC_FIELDS`, `SCREENER_ENUM_FIELDS`, `SCREENER_BOOLEAN_FIELDS`, `SCREENER_FIELD_IDS`, `screenConditionSchema`, `screenQuerySchema`, `screenRowSchema`, `screenResultSchema`, `screenerFieldInfoSchema` (TS-only), `SCREENER_PRESETS`, `derivativeScreenQuerySchema`, `derivativeScreenRowSchema`, `derivativeScreenResultSchema`, `savedScreenWriteSchema`, `savedScreenSchema` (`query` nullable, `invalidReason: string \| null`), `savedScreenListSchema` |
| `performance.ts` | `RISK_FREE_RATE_ANNUAL = 0.05` (⚠ cấu hình được sau), `PERFORMANCE_RANGES`, `BENCHMARK_SYMBOLS`, `PERFORMANCE_ACCOUNTS`, `performanceRangeSchema`, `benchmarkSymbolSchema`, `performanceAccountSchema`, `performanceQuerySchema`, `performanceMetricsSchema`, `performanceSeriesPointSchema`, `performanceResultSchema` |
| `dashboard.ts` | `DASHBOARD_GRID_COLS = 12`, `DASHBOARD_MAX_WIDGET_HEIGHT = 12`, `DASHBOARD_WIDGET_IDS` (`account_overview`, `performance`, `allocation`, `watchlist_mini`, `recent_alerts`, `market_indices`, `top_movers`, `screen_watch`), `dashboardWidgetIdSchema`, `dashboardWidgetLayoutSchema`, `dashboardLayoutSchema`, `DEFAULT_DASHBOARD_LAYOUT` |
| `backtest.ts` | `BACKTEST_MAX_YEARS = 10`, `BACKTEST_MAX_SYMBOLS = 100`, `BACKTEST_DAILY_RUNS = 10`, `BACKTEST_KEEP_RESULTS = 20`, `BACKTEST_DISCLAIMER`, `BACKTEST_STATUSES`, `BACKTEST_EXIT_REASONS`, `backtestUniverseSchema`, `backtestSpecSchema`, `backtestEquityPointSchema`, `backtestTradeSchema`, `backtestMetricsSchema`, `backtestResultSchema`, `backtestCreateResponseSchema`, `backtestRunSummarySchema`, `backtestRunDetailSchema`, `backtestRunListSchema` |
| `seasons.ts` | `SEASON_MARKETS` (= `MARKETS`), `SEASON_ACCOUNT_KINDS` (thêm `international`), `LEADERBOARD_KINDS`, `seasonTimeZone`, `seasonCurrency`, `SEASON_STATUSES`, `SEASON_ENTRY_STATUSES`, `SEASON_MIN_FILLS = 5`, `SEASON_MIN_SYMBOLS = 3`, `TOP_PUBLIC_RANKS = 10`, `LEADERBOARD_RANGES`, `seasonStatus`, `seasonWriteSchema`, `seasonSchema`, `seasonListSchema`, `standingRowSchema`, `seasonStandingsResponseSchema`, `meSeasonEntrySchema`, `meSeasonSummarySchema`, `meSeasonsResponseSchema`, `adminSeasonEntrySchema`, `adminSeasonEntriesResponseSchema`, `disqualifyRequestSchema`, `leaderboardQuerySchema`, `leaderboardRowSchema`, `leaderboardResponseSchema`, `userSettingsSchema`, `updateUserSettingsSchema` |
| `blog.ts` (S14) | `BLOG_CATEGORIES`, `BLOG_STATES`, `BLOG_MARKET_VIEW_DISCLAIMER`, `BLOG_IMAGE_MAX_BYTES = 2_097_152`, `BLOG_IMAGE_MIME_TYPES`, `BLOG_SYMBOLS_MAX = 10`, `BLOG_SLUG_MAX = 120`, `BLOG_LIST_MAX = 30`, schema bài công khai/admin, create/update (refine: `publishAt` chỉ với `schedule`), preview, ảnh |
| `foreign.ts` (S14) | `foreignFlowSchema` (VND, `roomRemaining` có thể null), `FOREIGN_LATEST_MAX_SYMBOLS = 100`, response latest/history/top, `timeSalesRowSchema` (`{ ts, price, volume, side }`; trong Valkey là tuple `[ts, px, vol, side]`), `TIME_SALES_MAX_ROWS = 500`; sinh sang Python |
| `fundamentals.ts` (S14) | `PEER_MEDIAN_MIN = 5`, `STATEMENT_PERIOD_LIMIT = { year: 5, quarter: 20 }`, response statements (ô VND số nguyên an toàn hoặc null)/peers/shareholders/dividends |
| `board-columns.ts` (S14) | `BOARD_COLUMN_IDS`, `DEFAULT_BOARD_COLUMNS`, `boardColumnsSchema` (`symbol` đứng đầu, không ẩn, không trùng); `market-rules/seed.json` xuất thêm qua `exports` cho trang `/learn` |

Sinh mã: `generated/schema/contracts.schema.json`, `generated/indicator-catalog.json`, `data/.../contracts/_generated.py`; `pnpm contracts:check` bắt lệch.

## 7. Bảng DB theo chủ sở hữu

Migration: `db/migrations/` (dbmate); `db/schema.sql` chỉ là bản dump tham chiếu.

| Chủ sở hữu (ghi) | Bảng / view | Migration |
|---|---|---|
| Data plane, batch | `instruments`, `cw_details`, `future_details`, `trading_calendar`, `job_runs`, `ohlcv_1d` | `20261120000001_reference.sql`, `20261120000002_ohlcv_1d.sql` |
| Data plane, batch | `ohlcv_1d_raw`, `adjustment_events` | `20261207000002_adjustments.sql` |
| Data plane, batch | `indicators_daily` | `20261207000001_indicators_daily.sql` |
| Data plane, batch | `instrument_groups` (`VN30`, `CW:<underlying>`) | `20261222000002_instrument_groups.sql` |
| Data plane, batch | `reference_prices` (`ref > 0`, `floor <= ref <= ceil`) | `20261223000001_reference_prices.sql` |
| Data plane, realtime | `ohlcv_1m` (hypertable), `ohlcv_5m`, `ohlcv_15m`, `ohlcv_1h` (view tổng hợp liên tục) | `20261222000001_ohlcv_1m.sql` |
| Data plane (đọc bởi API) | `continuous_futures_on(as_of)` (API truyền ngày giao dịch theo clock app); view `continuous_futures` (theo `now()` của DB, chỉ data plane dùng) | `20261222000003_vn30f1m_view.sql` |
| API, auth | `users` (xoá mềm `deleted_at`; unique `lower(email)` một phần `WHERE deleted_at IS NULL`), `sessions`, `auth_tokens` (`verify_email`, `reset_password`) | `20261221000001_users_auth.sql`, `20261221000003_users_email_unique_active.sql` |
| API, watchlist | `watchlists` (`version`), `watchlist_items` (`position`) | `20261221000002_watchlists.sql` |
| API / Worker, trading | `market_rule_sets`, `paper_accounts` (thêm `season_id`, `paper_accounts_competition_season_check`, `paper_accounts_season_id_idx`), `orders`, `fills`, `cash_balances`, `positions`, `futures_balances`, `futures_positions`, `corporate_actions`, `corporate_action_observations`, `instrument_settlements`, `ledger_journals`, `ledger_postings` | `20270118000001_market_rule_sets.sql`, `20270118000002_paper_trading.sql`, `20270118000003_ledger.sql`, `20270201000001..004_*.sql`, `20270503000001_seasons.sql` |
| Data plane, batch | `financial_items`, `financial_statements`, `company_profiles`, `financial_fetch_state` | `20270308000001_financial_statements.sql` |
| Data plane, batch | `portfolio_nav_daily` (`PK (account_id, date)`, `ON DELETE CASCADE` theo `paper_accounts`, index `portfolio_nav_daily_date_idx`) | `20270412000001_portfolio_nav_daily.sql` |
| API / Worker, notifications | `notifications` (`dispatched_at`, `UNIQUE (user_id, dedupe_key)`, partial index `WHERE dispatched_at IS NULL`, `notifications_type_check` gồm `screen_changed`, `backtest_done`, `conditional_triggered`, `conditional_rejected`, `calendar_event`, `market_degraded` (migration `20270615000002`), `blog_moderated`, `blog_comment`, `blog_reply` (migration `20270701000001`); `notification_preferences` nhận nhóm `calendar`), `notification_preferences`, `notification_settings`, `notification_deliveries`, `telegram_links`, `telegram_chats`, `push_subscriptions` | `20270222000001_notifications.sql`, `20270308000002_notification_delivery.sql`, `20270405000002_notification_screen_changed.sql`, `20270426000002_notification_backtest_done.sql`, `20270510000002_notifications_s11.sql` |
| API / Data worker, backtest | `backtest_runs` (`status`, `spec jsonb`, `resolved_symbols text[]`, `warnings text[]`, index `(status, created_at)` và `(user_id, created_at DESC)`), `backtest_results` (`run_id PK FK ON DELETE CASCADE`, `equity/trades/metrics jsonb`) | `20270426000001_backtests.sql` |
| API, screener | `saved_screens` (`UNIQUE (user_id, name)`, `CHECK (char_length(name) BETWEEN 1 AND 80)`, `saved_screens_user_updated_idx`) | `20270405000001_saved_screens.sql` |
| API, dashboard & settings | `user_settings` (`user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE`, `dashboard_layout jsonb`, `public_performance boolean NOT NULL DEFAULT false`, `updated_at`) | `20270419000001_user_settings.sql`, `20270503000002_user_settings_public_performance.sql` |
| API / Data plane, seasons | `seasons` (`market` ∈ sáu thị trường, `account_kind = 'international'` khi và chỉ khi `market <> 'vn'`, `ends_on > starts_on`, `cancelled_at`), `season_entries` (`PK (season_id, user_id)`, `UNIQUE (account_id)`, index `season_entries_user_id_idx`), `season_standings` (`PK id` identity, `UNIQUE (season_id, date, user_id)`, `user_id`/`account_id` nullable `ON DELETE SET NULL` cho dòng mùa đã kết thúc của người dùng bị xoá cứng (BR-05), index `season_standings_user_id_idx`, `season_standings_account_id_idx`) | `20270503000001_seasons.sql`, `20270710000001_season_markets.sql` |
| API / Worker, lệnh điều kiện | `conditional_orders` (`side IN ('buy', 'sell')`, xem `07-trading.md` §3b; `orders.origin` thêm `'conditional'`) | `20270510000001_conditional_orders.sql`, `20270616000001_conditional_orders_side.sql` |
| Worker, lịch | `calendar_reminders_sent` (`PK (user_id, event_key)`, `trading_date`, `ON DELETE CASCADE` theo `users`) | `20270510000003_calendar_reminders.sql` |
| Data (news job) / API, tin tức | `news_sources` (cấu hình nguồn RSS: `region`, `feed_url` duy nhất `https://`, `language`, `enabled`, `consecutive_failures`, `last_fetched_at`, `last_error`; seed `vietstock-chung-khoan`, `vnexpress-kinh-doanh`), `news_items` (`url` duy nhất, `title_key` cho luật trùng 24 giờ, index `(region, published_at DESC, id DESC)`), `news_item_symbols` (`removed_at` khi admin gỡ), `news_tag_exclusions` (seed `VND`) | `20270517000001_news.sql` |
| Data (EOD) / API, tổng quan | `volume_profiles` (`PK (symbol, minute_of_session)`, mốc 5 phút từ 09:00 VN, `avg_cum_volume`, `sessions`, `computed_for`); `user_settings.start_page` (`dashboard`\|`home`, mặc định `dashboard`, BR-118) | `20270517000002_market_overview.sql` |
| API / Worker, alerts | `alerts` (partial index `(timeframe, status) WHERE status = 'active'`, index `(user_id, created_at DESC)`), `alert_events` (`UNIQUE (alert_id, bar_ts)`) | `20270222000004_alerts.sql` |
| API, biểu đồ (S13) | `chart_layouts` (PK `(user_id, symbol)`, `version`, `layout` jsonb, `drawing_count` 0–200, `instrument_symbol` FK) | `20270524000001_chart_layouts.sql`, `20270524000003_chart_layout_aliases.sql` |
| API, nhật ký (S13) | `order_journal_notes` (PK `order_id`, `reason`/`exit_plan` ≤ 2.000, `tag` ≤ 40) | `20270524000002_order_journal_notes.sql` |
| API, blog (S14) | `blog_images` (bytes ảnh, MIME, kích thước ≤ 2 MiB), `blog_posts` (`slug` duy nhất, `status` ∈ `draft`/`scheduled`/`hidden`, `publish_at`, `content_updated_at`, `symbols text[]` GIN, `cover_image_id`, `author_id` `ON DELETE SET NULL`; "đã đăng" = `scheduled` và `publish_at <= now()`) | `20270531000001_blog.sql` |
| API / Worker, blog cộng đồng | `blog_posts` thêm `kind`, `moderation` (`none`/`auto_hidden`/`removed`), `moderation_reason`, `first_published_at`, `deleted_at`; `blog_authors` (`public_id`, `blocked_at`, `blocked_reason`), `blog_likes`, `blog_comments`, `blog_reports` (duy nhất theo người báo cáo và đối tượng). Worker `purge-deleted-users` dọn cùng các bảng này (`apps/worker/src/eod/purge-blog.ts`, BR-214) | `20270701000001_community_blog.sql` |
| Data plane, batch (S14) | `foreign_flows_daily` (PK `(symbol, date)`, VND), `company_shareholders` (PK `(symbol, owner_name, public_date)`, `percentage` 0–1) | `20270531000002_foreign_flows_daily.sql`, `20270531000003_company_shareholders.sql` |
| API, settings (S14) | `user_settings.board_columns jsonb NULL`, `user_settings.onboarding_done boolean NOT NULL DEFAULT false` | `20270531000004_user_settings_board_onboarding.sql` |
| Data plane / API, quốc tế (S15) | `instruments.market`/`currency` (CHECK `vn\|us`, `VND\|USD`; `exchange` thêm `NYSE`, `NASDAQ`), `orders.market` thêm `NYSE`/`NASDAQ`, `trading_calendar` thêm `market`, `opens_at`, `closes_at`, khoá `(market, date)` | `20270607000001_instruments_market.sql`, `20270607000002_orders_market_us.sql`, `20270607000003_trading_calendar_market.sql`; CHECK `currency` theo `market` (VND cho `vn`, USD cho `us`): `20270607000012_instruments_market_consistency.sql` |
| Data plane / API, trang thị trường (S17) | `instruments.sector` (ngành theo rổ), `topMoversMinValueMinor` trong bộ quy tắc từng thị trường, `news_symbol_aliases`, `news_alias_stopwords`, 6 nguồn tin quốc tế (bật từ `…05`), `instruments.currency` của LSE nhận `GBP`/`USD`/`EUR` | `20270620000001_instruments_sector.sql`, `20270620000002_top_movers_threshold.sql`, `20270620000003_news_international.sql`, `20270620000004_quote_currency.sql`, `20270620000005_news_international_enable.sql` |
| API / Worker, sổ cái quốc tế (S15) | `paper_accounts.kind` thêm `international`; trigger `ledger_assert_posting_unit` (đơn vị `cash.*` theo loại tài khoản), journal kind `fx_hold`/`fx_fill`/`fx_release`, `ref_type` `fx_order`; `wallet_balances` (`PK (account_id, currency)`, `available`/`held` ≥ 0) | `20270607000004_paper_accounts_international.sql`, `20270607000005_ledger_currency_units.sql`, `20270607000009_wallet_balances.sql`; `fut.position` cũng từ chối đơn vị tiền: `20270607000013_ledger_fut_position_units.sql` |
| API / Worker, luật Mỹ (S15) | `market_rule_sets.scope` thêm `US`, `US_FEES`, `CORPORATE_US` (dòng seed `2000-01-01`) | `20270607000006_market_rule_sets_us.sql` |
| Data plane, `us-ingestor` (S15) | `ohlcv_15m_delayed` (hypertable chunk 7 ngày, nén sau 30 ngày, `PK (symbol, ts)`) | `20270607000007_ohlcv_15m_delayed.sql` |
| Data plane / API / Worker, đổi tiền (S15) | `fx_rates` (`PK (pair, ts)`, `pair` ∈ `EURUSD\|GBPUSD\|USDJPY`), `fx_orders` (`status` `pending\|filled\|cancelled\|expired`, `rate`/`amount_to` khi khớp, index một phần `WHERE status = 'pending'`); `corporate_actions.source` thêm `yahoo`, `kind` thêm `split` | `20270607000008_fx.sql` |
| Worker, khớp lệnh Mỹ (S15) | `orders.matched_through timestamptz NULL` (giờ kết thúc nến cuối đã xét, chống khớp trùng khi mã đổi luồng 1m ↔ 15m) | `20270607000010_orders_matched_through.sql` |
| Data plane / Worker, cổ tức Mỹ (S15) | `corporate_actions.cash_per_share_scale smallint NOT NULL DEFAULT 0` (CHECK `0\|2`; `cash_per_share` = đơn vị nhỏ nhất × 10^scale, Yahoo = 2 tức 1/10.000 USD; dòng Yahoo cũ được nhân 100) | `20270607000011_corporate_actions_cash_scale.sql` |

`sessions`, `auth_tokens`, `watchlists` đều `ON DELETE CASCADE` theo `users`; `watchlist_items` cascade theo `watchlists` và tham chiếu `instruments(symbol)`.
