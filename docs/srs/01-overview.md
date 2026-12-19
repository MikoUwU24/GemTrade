# 01. Tổng quan hệ thống

## 1. Tiến trình đang chạy

| Tiến trình | Mã nguồn | Cổng / vai trò | Khởi chạy |
|---|---|---|---|
| `api` | `apps/api` (Fastify 5, `src/server.ts`) | `API_PORT`, mặc định 3001; HTTP `/api/v1` và WebSocket `/ws`; metrics riêng `127.0.0.1:${METRICS_PORT}` (mặc định 9464, `/metrics`) | `pnpm --filter @gemtrade/api build` rồi `node apps/api/dist/server.js` (`pnpm start`) |
| `worker` | `apps/worker` (`src/main.ts`) | `WORKER_ROLES` (`matcher,eod,notifier`): khớp lệnh theo `md:bars:1m`, hết hạn phiên, thanh toán T+2; `eod` mở HTTP nội bộ `INTERNAL_JOBS_PORT` (8091); `notifier` phân phối và gửi thông báo đa kênh; metrics riêng `127.0.0.1:${METRICS_PORT}` (mặc định 9465, `/metrics`) | `pnpm --filter @gemtrade/worker build` rồi `node apps/worker/dist/main.js` (`pnpm worker:start`) |
| `web` | `apps/web` (React 19 + Vite) | 5173; proxy `/api` và `/ws` (ws) tới `API_DEV_URL` (mặc định `http://127.0.0.1:3001`), `apps/web/vite.config.ts` | `pnpm --filter @gemtrade/web dev` |
| `ingestor` | `data/src/gemtrade_data/realtime/ingestor.py` | Nguồn tick → `md:ticks`, `sys:session`; failover | Compose profile `realtime` |
| `processor` | `realtime/processor.py` | `md:ticks` → nến 1m, quote, pub/sub, `ohlcv_1m` | Compose profile `realtime` |
| `archiver` | `realtime/archiver.py` | `md:ticks` → Parquet bronze | Compose profile `realtime` |
| `us-ingestor` | `data/src/gemtrade_data/international/us_ingest.py` (`gemtrade-data ingest-us --us-realtime`) | Thị trường Mỹ (F-31): nến 15 phút trễ (Alpaca REST SIP), luồng IEX realtime cho 30 mã (`US_REALTIME`, chỉ khi có `ALPACA_API_KEY`/`ALPACA_API_SECRET` và cờ `--us-realtime`), tỷ giá Yahoo 15 phút, độ tươi `fresh:{sym}` và `market:us:status`; không đi qua `md:ticks` hay processor DNSE | Compose profile `realtime` |
| `intl-ingestor` | `data/src/gemtrade_data/international/intl_ingest.py` (`gemtrade-data ingest-intl [--markets xetra,lse,paris,tse]`) | XETRA, LSE, Euronext Paris, TSE (F-31, P9.2): nến 15 phút trễ từ Yahoo cho cả bốn thị trường trong một tiến trình (mỗi thị trường một vòng lặp, slot phút 1/16/31/46), `fresh:{sym}`, `market:{m}:status`, `market:{m}:last_ok`, `sys:state:{m}`, `sys:session:{m}`; một thị trường lỗi không làm dừng thị trường khác; không cần khoá API | Compose profile `realtime` |
| `dagster-webserver` | `orchestration/definitions.py` | `127.0.0.1:3070` | Compose profile `batch` |
| `dagster-daemon` | cùng code location | chạy schedule `nightly_eod_schedule`, `preopen_reference_schedule` | Compose profile `batch` |
| `postgres` | `timescale/timescaledb:2.17.2-pg16` | `GEMTRADE_PG_PORT`, mặc định **5433** | luôn có (không profile) |
| `valkey` | `valkey/valkey:8.0`, `--maxmemory 256mb --maxmemory-policy noeviction` | `GEMTRADE_VALKEY_PORT`, mặc định **6380** | luôn có |
| `mailpit` | `axllent/mailpit:v1.21` | SMTP `127.0.0.1:1025`, UI `127.0.0.1:8025` | luôn có |
| `dbmate` | `ghcr.io/amacneil/dbmate:2.28.0` | chạy migration một lần | profile `tools` |
| `prometheus` | `prom/prometheus:v3.2.1` | `127.0.0.1:9090`; thu thập `localhost:9090`, `host.docker.internal:9464` (`gemtrade-api`), `host.docker.internal:9465` (`gemtrade-worker`) mỗi 15 s (`infra/monitoring/prometheus.yml`), lưu TSDB 30 ngày | Compose profile `monitoring` |
| `grafana` | `grafana/grafana-oss:11.5.2` | `127.0.0.1:3300` → `3000`; datasource `Prometheus` và `Postgres` (chỉ đọc), dashboard `API & realtime` (`api-realtime.json`) và `Sức khỏe dữ liệu` (`data-health.json`) | Compose profile `monitoring` |
| `uptime-kuma` | `louislam/uptime-kuma:1.23.16` | `127.0.0.1:3301` | Compose profile `monitoring` |
| `caddy` | `caddy:2.8.4-alpine`, `infra/Caddyfile` | `127.0.0.1:8443` → `443` (chứng chỉ `local_certs`); `/`, `/news`, `/market` → `GET /api/v1/page/{home,news,market}` (thẻ SEO + đoạn HTML tĩnh, BR-159), `/api/*`, `/ws*` → `host.docker.internal:${EDGE_API_PORT:-3007}`, còn lại phục vụ tĩnh `apps/web/dist`; dòng `header_up CF-Connecting-IP {X-Test-Client-IP}` chỉ dùng cho test cục bộ | Compose profile `edge` |

Nguồn: `infra/docker-compose.yml`. Ba dịch vụ realtime dùng chung image Dagster (`gemtrade-data:local`, `infra/dagster/Dockerfile`), có `init: true`; `archiver` có `stop_grace_period: 30s`; cả ba `restart: unless-stopped`. Postgres tạo thêm database `dagster` lúc khởi tạo (`db/init/01-dagster-db.sql`).

## 2. Profile Compose và lệnh

| Profile | Dịch vụ | Lệnh |
|---|---|---|
| (không) | `postgres`, `valkey`, `mailpit` | `pnpm db:up` |
| `tools` | `dbmate` | `pnpm db:migrate`, `pnpm db:test:prepare` (DB `gemtrade_test`) |
| `batch` | `dagster-webserver`, `dagster-daemon` | `pnpm batch:up` |
| `realtime` | `ingestor`, `processor`, `archiver`, `us-ingestor`, `intl-ingestor` | `pnpm realtime:up` (chỉ ba dịch vụ đầu); `us-ingestor`, `intl-ingestor`: `docker compose -f infra/docker-compose.yml --profile realtime up -d --build us-ingestor intl-ingestor` |
| `monitoring` | `prometheus`, `grafana`, `uptime-kuma` | `docker compose -f infra/docker-compose.yml --profile monitoring up -d` |
| `edge` | `caddy` | `pnpm e2e:edge` (build api + web, bật `caddy`, chạy `playwright.edge.config.ts`; để `caddy` chạy sau khi xong) |

Đo RAM toàn stack: `pnpm ops:ram-check -- --minutes N [--interval-seconds S] [--process tên=pid]` (`scripts/ops/ram-check.mjs`) lấy mẫu `docker stats` của mọi container `gemtrade-*` cộng tiến trình host, in mức đỉnh theo dịch vụ và tổng; thoát 1 nếu vượt `BUDGET_BYTES` = 8 GiB (ADR-20). Lần đo S11: đỉnh 2,26 GiB.

Biến Compose điều khiển realtime (`infra/docker-compose.yml`): `REALTIME_INGEST_ARGS` (mặc định `--primary binance --standby none --symbols BTCUSDT,ETHUSDT --session always`), `REALTIME_PROCESSOR_CLOCK` (`live` hoặc `replay`), `REALTIME_REPLAY_DIR` (mặc định `../data/.bronze/replay`, mount `/replay` chỉ đọc). Volume: `pgdata`, `bronze` (mount `/bronze`), `gold` (mount `/gold`), `dagster_home`, `prometheus_data`, `grafana_data`, `uptime_kuma_data`.

## 3. Luồng dữ liệu

```mermaid
flowchart LR
  DNSE[DNSE REST + stream] --> ING[ingestor]
  BIN[Binance / replay] --> ING
  ING -->|XADD md:ticks, PUBLISH sys:session| VK[(Valkey)]
  VK -->|group processor| PRO[processor]
  VK -->|group archiver| ARC[archiver]
  PRO -->|quote:*, bar1m:*, q:*, bar:*:1m, idx:*, md:bars:1m| VK
  PRO -->|upsert ohlcv_1m| PG[(Postgres/Timescale)]
  ARC --> BR[(bronze Parquet)]
  DG[Dagster / CLI] -->|ohlcv_1d, indicators_daily, catalog, reference_prices| PG
  DNSE -->|history, secdef| DG
  DG --> BR
  PG --> API[api]
  VK --> API
  API -->|REST /api/v1, WS /ws| WEB[web]
  API -->|SMTP| MP[Mailpit]
```

Hai đường: **batch** (CLI/Dagster, lịch sử ngày, chỉ báo, danh mục, giá tham chiếu; xem [02](02-data-plane.md)) và **realtime** (tick → bar/quote; xem [03](03-realtime.md)). `api` đọc Postgres cho lịch sử và Valkey cho quote/phiên; `/ws` đẩy pub/sub Valkey tới trình duyệt (xem [04](04-api-and-contracts.md)).

Thị trường Mỹ (F-31) có đường thứ ba cạnh realtime VN: `us-ingestor` ghi `ohlcv_1m`/`md:bars:1m` (30 mã realtime), `ohlcv_15m_delayed`/`md:bars:15m` (các mã còn lại), `quote:{sym}`, `fresh:{sym}`, `market:us:status` và `fx_rates`, không đụng `md:ticks`; lịch Mỹ, nến ngày, `GSPC.US` và NAV USD đi theo batch (`sync-us-daily`, `international-nav`, [02](02-data-plane.md)); chi tiết khoá ở [03](03-realtime.md). XETRA, LSE, Paris và TSE (P9.2) đi theo cùng mẫu với `intl-ingestor` (chỉ nến 15 phút trễ, không có mã realtime), batch theo vùng `eu_daily_sync` và `tse_daily_sync`, và cùng tài khoản quốc tế bốn ví.

## 4. Biến môi trường (chỉ tên)

Mẫu: `infra/.env.example`. Python đọc qua `gemtrade_data/config.py` (`Settings.from_env`) và `cli.py`; API đọc qua `apps/api/src/config.ts`; worker đọc qua `apps/worker/src/config.ts`.

| Biến | Dùng bởi | Ghi chú |
|---|---|---|
| `DATABASE_URL` | data, api | Bắt buộc (`Settings.from_env`, `config.ts`). `archive` không cần |
| `TEST_DATABASE_URL` | test DB | DB `gemtrade_test` |
| `BRONZE_URI` | data | Mặc định `file://./.bronze` (`DEFAULT_BRONZE_URI`); `archive` và `md build-replay` chỉ nhận `file://` |
| `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | data | Chỉ khi `BRONZE_URI` không phải `file://` (`Settings.storage_options`) |
| `SOURCE_DELAY_SEC` | data | Giãn cách request nguồn lịch sử, mặc định 1.0 |
| `HISTORICAL_SOURCE` | data | `dnse` (mặc định) hoặc `ssi`; ghi đè bằng `--source` |
| `DNSE_BASE_URL`, `DNSE_API_KEY`, `DNSE_API_SECRET`, `DNSE_DATE_HEADER`, `DNSE_API_VERSION` | data | `DNSE_BASE_URL` mặc định `https://openapi.dnse.com.vn` |
| `DNSE_STREAM_URL` | data | Có trong `config.py` và `.env.example`; mặc định `wss://ws-openapi.dnse.com.vn/v1/stream?encoding=msgpack` |
| `SSI_BASE_URL`, `SSI_CONSUMER_ID`, `SSI_CONSUMER_SECRET` | data | Nguồn dự phòng SSI |
| `VALKEY_URL` | data, api | Mặc định `redis://localhost:6380/0` (cả `cli.py` và `config.ts`) |
| `TEST_VALKEY_URL` | test | Valkey db 15 |
| `APP_ORIGIN` | api, worker | Mặc định `http://localhost:5173`; chuẩn hoá về origin; tham chiếu CSRF (mutation), kiểm `Origin` khi nâng cấp WS, và gốc link trong mail (kể cả link huỷ nhận của worker `notifier`) |
| `SMTP_URL` | api, worker | Mặc định `smtp://127.0.0.1:1025` |
| `MAIL_FROM` | api, worker | Mặc định `GemTrade <no-reply@gemtrade.local>` |
| `ALPACA_API_KEY`, `ALPACA_API_SECRET` | data (`ingest-us`, `sync-us-daily`, `us-ingestor`) | Alpaca Market Data v2 (F-31); thiếu thì `ingest-us` bỏ qua cả luồng realtime lẫn lượt poll giá trễ (log cảnh báo, không lộ khoá) và `sync-us-daily` bỏ qua phần bù nến 15 phút. Test `live` đọc cùng hai biến; không bao giờ đọc `infra/.env` trong code |
| `NOTIFY_LINK_SECRET` | api, worker | **Bắt buộc** (≥ 32 ký tự) khi khởi động `api` và khi `worker` bật role `notifier`; ký/xác thực token HMAC-SHA256 cho `GET /api/v1/notifications/unsubscribe` |
| `API_PORT` | api | Mặc định 3001 (`config.ts`); có trong `.env.example` |
| `TRUST_PROXY` | api | `false` (mặc định) hoặc danh sách IP/CIDR của proxy phân cách dấu phẩy (Fastify `trustProxy`). `true` bị từ chối khi khởi động (sẽ tin `X-Forwarded-For` của mọi client). Chỉ khi peer socket trực tiếp nằm trong danh sách thì mới tin `CF-Connecting-IP` (ưu tiên) hoặc `X-Forwarded-For`; peer khác dùng địa chỉ socket bất kể header (`client-ip.ts`, `createClientIpResolver`). Cùng một resolver cho giới hạn kết nối WS theo IP và khoá đăng nhập `login_fail:{email}:{ip}`. Nếu Caddy nhận kết nối không qua Cloudflare, Caddy phải ghi đè `CF-Connecting-IP` |
| `WS_ALLOW_MISSING_ORIGIN` | api | `false` (mặc định) hoặc `true`: `true` cho phép nâng cấp `/ws` không có `Origin` khi không kèm cookie `gt_session` (công cụ không phải trình duyệt); không bao giờ cho request mang cookie |
| `NODE_ENV` | api | `production` thêm `Secure` vào cookie phiên |
| `API_DEV_URL` | web (Vite) | Đích proxy dev |
| `GEMTRADE_PG_PORT`, `GEMTRADE_VALKEY_PORT` | Compose | Cổng host |
| `REALTIME_INGEST_ARGS`, `REALTIME_PROCESSOR_CLOCK`, `REALTIME_REPLAY_DIR` | Compose | Xem mục 2 |
| `PLAYWRIGHT_WEB_PORT`, `PLAYWRIGHT_API_PORT` | e2e | Mặc định 5175 và 3005 (`apps/web/playwright.config.ts`) |
| `MARKET_CLOCK` | api, worker | `live` (mặc định) hoặc `replay` (đồng hồ theo `sys:session`) |
| `WORKER_ROLES` | worker | Danh sách vai trò phân cách dấu phẩy (`matcher`, `eod`, `notifier`), mặc định `matcher` |
| `NOTIFIER_POLL_MS` | worker | Chu kỳ poll của role `notifier` (ms), mặc định `2000` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` | worker, api | Tuỳ chọn; thiếu thì tắt kênh Telegram và ẩn nút kết nối trên web |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | api, worker | Tuỳ chọn; phải đặt đủ cả 3 biến hoặc bỏ trống cả 3 — đặt thiếu (1–2 biến) sẽ fail-fast lúc khởi động cả `api` và `worker` |
| `WORKER_CONSUMER` | worker | Tên consumer trong group `matcher` trên `md:bars:1m`, mặc định `matcher-1` |
| `INTERNAL_JOBS_PORT` | worker | Cổng HTTP nội bộ cho role `eod`, mặc định `8091` |
| `INTERNAL_JOBS_TOKEN` | worker, data | Bearer token (≥ 32 ký tự) xác thực `POST /internal/jobs/{name}` |
| `TRADING_JOBS_URL` | data | URL gốc của worker `eod` (mặc định `http://worker:8091` trong Compose) |
| `METRICS_HOST` | api, worker | Địa chỉ bind cho HTTP listener nội bộ phục vụ `GET /metrics` Prometheus; mặc định `127.0.0.1` (trên Linux khi Prometheus chạy trong container scrape `host.docker.internal`, đặt thành IP bridge Docker và chặn cổng `9464`/`9465` từ ngoài bằng firewall) |
| `METRICS_PORT` | api, worker | Cổng HTTP riêng phục vụ `GET /metrics` Prometheus; mặc định `9464` (`api`) và `9465` (`worker`). Không đặt cùng một cổng khi chạy cả hai trên cùng máy |
| `GRAFANA_PG_USER`, `GRAFANA_PG_PASSWORD` | Compose (`monitoring`) | Tài khoản Postgres chỉ đọc cho datasource Grafana (`GRAFANA_PG_USER` mặc định `gemtrade_ro`, cấp tối thiểu qua `infra/monitoring/init-readonly-role.sql` chỉ `SELECT` trên 5 bảng `public.ohlcv_1d`, `public.indicators_daily`, `public.portfolio_nav_daily`, `public.job_runs`, `gold.screener_snapshot`) |

Không ghi giá trị khoá bí mật vào tài liệu; `infra/.env` bị gitignore.
