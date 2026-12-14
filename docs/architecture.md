# GemTrade — Kiến trúc hệ thống (bản thảo thảo luận)

> **Trạng thái:** v0.2 · 2026-11-21 · đã đồng bộ với `docs/business-spec.md` và `docs/technical-design.md`. Chi tiết kỹ thuật từng chức năng (matcher, sổ cái, thông báo, backtest…) nằm ở technical-design; tài liệu này giữ bức tranh tổng thể.
> **Đầu vào:** yêu cầu sản phẩm + báo cáo GR1 *"Phân tích kiến trúc và thiết kế các hệ thống giao dịch tài chính đa nền tảng"* (`gr1_2.pdf`, phân tích FireAnt, TradingView, Yahoo Finance, VietStock, Rakuten Securities, SSI iBoard).
> **Triết lý:** *Nhà nghèo học giỏi* — tối thiểu chi phí, tối đa chức năng, và **mỗi thành phần phải dạy được một kỹ năng thật** (data engineering + web).

---

## 0. TL;DR

| Câu hỏi | Quyết định đề xuất |
|---|---|
| Kiểu kiến trúc | **Modular monolith** (web/API, TypeScript) + **data plane riêng** (Python). Không microservices. |
| CSDL chính | **PostgreSQL 16 + TimescaleDB** — một DB cho cả OLTP (user, lệnh, cảnh báo) và time-series (OHLCV). |
| Nguồn realtime | **DNSE LightSpeed** (WebSocket) chính, **SSI FastConnect** dự phòng; Yahoo Finance chỉ cho benchmark quốc tế (§5.7). |
| Nguồn lịch sử (nến ngày) | **DNSE LightSpeed REST** chính (không cần IP cố định), **SSI FastConnect Data** dự phòng (cần IP đăng ký) — ADR-19. |
| Real-time bus | **Redis (Valkey)**: Pub/Sub để fan-out giá, Streams để xử lý tick/bar, cache giá mới nhất, rate-limit. |
| Giao thức tới client | **WebSocket JSON**, gộp 1 frame/giây/client; REST cho lịch sử và nguồn sự thật của dữ liệu người dùng. |
| Kho dữ liệu lạnh / phân tích | **Parquet trên Cloudflare R2** (free 10 GB, không phí egress) + **DuckDB** để query/backtest. |
| Biến đổi dữ liệu | Kiến trúc **medallion** (bronze → silver → gold), biến đổi bằng SQL (**dbt**), kiểm tra chất lượng bằng dbt tests. |
| Điều phối pipeline | P0: CLI + cron. Từ P1: **Dagster OSS** (1 container) điều phối cả DAG cuối ngày, gọi job TS qua HTTP nội bộ. |
| Frontend | **React + Vite (SPA)**, biểu đồ **TradingView Lightweight Charts** (Apache-2.0, miễn phí). |
| Email | **Resend / Brevo free tier** + gom nhóm (digest) + chống trùng. |
| Hạ tầng | Dev/demo: **laptop + Docker Compose**, demo công khai qua **Cloudflare Tunnel**. Production (từ P8): **1 VPS 8 GB** — Hetzner CAX21 (~6,5 EUR/tháng) hoặc VPS Việt Nam 8 GB — + Docker Compose + Caddy (phục vụ cả SPA, cùng origin) + Cloudflare free (ADR-20). |
| Chi phí mục tiêu | **0–10 USD/tháng** cho tới ~1.000 người dùng; ~30–50 USD/tháng cho ~10.000. |

Ý tưởng then chốt giúp tiết kiệm: **thị trường Việt Nam nhỏ** (~1.600 mã trên HOSE/HNX/UPCoM, giao dịch ~4,5 giờ/ngày). Toàn bộ dữ liệu nóng vừa trong RAM của một máy rẻ. Các hệ thống trong báo cáo GR1 dùng Kafka, Hadoop, microservices vì họ phục vụ hàng triệu người dùng toàn cầu — chúng ta **học từ thiết kế của họ nhưng không sao chép quy mô**.

---

## 1. Bài học rút ra từ báo cáo GR1

| Hệ thống | Điều học được | Áp dụng vào GemTrade |
|---|---|---|
| **FireAnt** | Tick → Message Broker → rẽ nhánh song song (bảng giá / alert engine / chỉ số phái sinh). Điểm yếu: watchlist lệch giữa web và mobile. | Một **stream tick duy nhất**, nhiều consumer group độc lập. Watchlist có **một nguồn sự thật phía server**, mỗi bản ghi có `version`, client cập nhật lạc quan rồi đối chiếu. |
| **TradingView** | Datafeed API tách 2 kênh: REST `/history` (UDF) + WebSocket `subscribeBars`. Alert đa điều kiện cần background worker + chống trùng/cảnh báo giả. Callback biểu đồ phải bất đồng bộ. | API tách đúng 2 kênh đó. Alert engine đánh giá theo **bar đóng**, có khóa idempotency. Adapter datafeed phía client theo đúng interface của Lightweight Charts. |
| **Yahoo Finance** | Dữ liệu cào thiếu ngày (gap), giá điều chỉnh sai sau chia tách → không dùng được cho bot. Biểu đồ DOM (ChartJS) chậm. | **Kiểm tra chất lượng dữ liệu là một tầng bắt buộc**: phát hiện gap, lưu **giá gốc + sự kiện điều chỉnh**; nguồn (DNSE) cấp sẵn giá đã điều chỉnh, ta phát hiện và ghi nhận việc điều chỉnh lại. Biểu đồ dùng Canvas. |
| **VietStock** | Moat nằm ở **chuẩn hóa báo cáo tài chính** (ngân hàng ≠ sản xuất), chỉ số được tính sẵn (pre-aggregated) cho screener. | Lớp **gold** tính sẵn `screener_snapshot`; schema BCTC có phân loại ngành (bank / non-bank / securities / insurance). |
| **Rakuten** | Observability (Zabbix, 57k metric), dồn nút thắt về DB có chủ đích. | Observability tối thiểu nhưng đủ: metrics + logs + uptime. Chấp nhận Postgres là nút thắt và đo nó. |
| **SSI iBoard** | Rate limit theo tài khoản / connection key, mã lỗi 429. Máy trạng thái lệnh điều kiện thường trú trong RAM. | Rate limit bằng Redis token bucket. Lệnh điều kiện / alert giữ state trong RAM của worker, snapshot định kỳ xuống DB. |

---

## 2. Nguyên tắc "nhà nghèo học giỏi"

1. **Một máy trước, nhiều máy sau.** Thiết kế ranh giới module để *có thể* tách, nhưng chỉ tách khi số đo chứng minh cần.
2. **Postgres làm được thì dùng Postgres.** Hàng đợi việc (pg-boss / outbox), full-text search, JSONB, time-series (Timescale) — trước khi thêm công cụ mới.
3. **Chỉ dùng phần mềm mã nguồn mở hoặc free tier không khóa chân.** Mọi dịch vụ ngoài (email, object storage, CDN) đều có thể thay bằng dịch vụ khác tương đương trong một buổi.
4. **Tính trước rẻ hơn tính lại.** Chỉ số kỹ thuật và chỉ số tài chính được tính một lần trong pipeline rồi lưu, không tính lại theo mỗi request.
5. **Lưu dữ liệu thô bất biến.** Bronze là append-only Parquet — sai ở silver/gold thì chạy lại (replay), không bao giờ mất dữ liệu gốc.
6. **Mỗi thành phần phải dạy được một kỹ năng.** Danh sách kỹ năng đạt được ở §14.
7. **Đo trước khi tối ưu.** Mọi "cần scale" phải đi kèm một con số (p95 latency, CPU, lag của consumer).

---

## 3. Phạm vi nghiệp vụ

### 3.1 Các module chức năng

| # | Module | Mô tả ngắn | Loại |
|---|---|---|---|
| M1 | **Market Data Realtime** | Bảng giá, giá khớp, khối lượng, biến động theo thời gian thực | Streaming |
| M2 | **Historical Data (OHLCV)** | Lưu trữ, truy vấn nến nhiều khung (1m, 5m, 15m, 1h, 1D, 1W), giá điều chỉnh | Batch + serving |
| M3 | **Indicator Engine** | SMA, EMA, RSI, MACD (mở rộng: Bollinger, Stochastic, ATR) | Batch + incremental |
| M4 | **Paper Trading** | Giao dịch giả lập với tiền ảo, khớp lệnh theo giá thật, phí, thuế, T+2 | OLTP |
| M5 | **Alert Engine** | Cảnh báo theo giá / chỉ số kỹ thuật / điều kiện kết hợp | Streaming |
| M6 | **Notification** | Email (và in-app, sau này Telegram/Web Push) | Async |
| M7 | **Screener** | Lọc theo P/E, ROE, vốn hóa… và theo tín hiệu kỹ thuật | Batch (gold) + query |
| M8 | **Personal Dashboard** | Watchlist, danh mục, so sánh hiệu suất danh mục với VN-Index/VN30 | Serving + batch |
| M0 | **Identity & Account** | Đăng ký, đăng nhập, cài đặt thông báo | OLTP |

### 3.2 Đặc thù thị trường Việt Nam cần mô hình hóa

Các đặc thù này quyết định tính đúng đắn của paper trading và alert, nên được đưa vào **một module cấu hình `market-rules`** dùng chung (thông số có thể thay đổi theo quy định — cần xác minh lại khi triển khai):

- **Sàn:** HOSE, HNX, UPCoM. Chỉ số tham chiếu: VN-Index, VN30, HNX-Index.
- **Phiên (HOSE):** ATO 9:00–9:15 · liên tục 9:15–11:30 · nghỉ trưa 11:30–13:00 · liên tục 13:00–14:30 · ATC 14:30–14:45 · thỏa thuận tới 15:00.
- **Biên độ giá:** HOSE ±7%, HNX ±10%, UPCoM ±15% so với giá tham chiếu (ngày đầu niêm yết khác).
- **Bước giá (HOSE):** < 10.000đ → 10đ; 10.000–49.950đ → 50đ; ≥ 50.000đ → 100đ.
- **Lô chẵn:** 100 cổ phiếu (lô lẻ 1–99 khớp riêng).
- **Thanh toán:** T+2 — cổ phiếu mua về chỉ được bán sau khi về tài khoản.
- **Phí & thuế:** phí môi giới ~0,15% (cấu hình được), thuế TNCN 0,1% trên giá trị bán.
- **Sự kiện doanh nghiệp:** chia cổ tức tiền/cổ phiếu, phát hành thêm, tách gộp → ảnh hưởng giá điều chỉnh và số cổ phiếu lưu hành (vốn hóa, EPS).
- **Lịch nghỉ lễ** (Tết âm lịch, 30/4, 2/9…) → bảng `trading_calendar`, dùng để phát hiện gap dữ liệu.

---

## 4. Kiến trúc tổng thể

### 4.1 Sơ đồ

```mermaid
flowchart LR
  subgraph SRC[Nguồn dữ liệu]
    RT[Realtime feed<br/>DNSE LightSpeed / SSI FastConnect]
    HIST[OHLCV lịch sử<br/>DNSE REST / SSI FastConnect]
    FUND[BCTC, sự kiện DN<br/>chốt ở P1]
    REPLAY[Replay simulator / Binance WS<br/>dev & test 24/7]
  end

  subgraph DATA[Data plane - Python]
    ING[ingestor<br/>chuẩn hóa tick, failover nguồn]
    ARCH[archiver<br/>tick → Parquet bronze]
    SP[stream processor<br/>tick→bar, indicator tăng dần,<br/>alert 1m / alert giá]
    BATCH[batch jobs / dbt<br/>bronze→silver→gold]
  end

  subgraph BUS[Redis / Valkey]
    XS[(Stream: ticks)]
    PS[(Pub/Sub: q:*, bar:*, user:*)]
    KV[(Giá mới nhất,<br/>rate-limit)]
  end

  subgraph STORE[Lưu trữ]
    PG[(PostgreSQL + Timescale<br/>OLTP + OHLCV nóng + gold)]
    R2[(R2 / S3: Parquet<br/>bronze + lưu trữ lạnh)]
  end

  subgraph APP[Application plane - TypeScript]
    API[API server<br/>REST + WebSocket gateway]
    NOTI[worker<br/>matcher, risk phái sinh,<br/>notifier, job EOD giao dịch]
  end

  WEB[React SPA<br/>Lightweight Charts]
  MAIL[Resend / Brevo]

  RT --> ING
  REPLAY --> ING
  ING --> XS
  XS --> ARCH
  ARCH --> R2
  XS --> SP
  SP --> PS
  SP --> KV
  SP --> PG
  HIST --> BATCH
  FUND --> BATCH
  R2 <--> BATCH
  BATCH --> PG
  PS --> API
  KV --> API
  PG <--> API
  API <--> WEB
  PG --> NOTI
  NOTI --> MAIL
```

### 4.2 Hai mặt phẳng (plane)

**Data plane (Python)** — sở hữu mọi thứ "dữ liệu đi vào và được biến đổi":
- `ingestor`: kết nối nguồn realtime, chuẩn hóa về schema `Tick` chung, ghi vào Redis Stream + buffer xuống Parquet (bronze).
- `stream-processor`: consumer group đọc tick → dựng bar 1 phút → cập nhật indicator tăng dần → đánh giá alert khung 1m và alert giá → publish quote đã gộp (coalesced). **Không khớp lệnh** (xem `worker`).
- `batch`: job hằng ngày/hằng quý — tải OHLCV lịch sử, BCTC, sự kiện DN; dbt biến đổi; tính screener, NAV danh mục.

**Application plane (TypeScript)** — sở hữu mọi thứ "người dùng chạm vào":
- `api`: REST (auth, watchlist, lệnh, alert CRUD, screener query, lịch sử nến) + WebSocket gateway (subscribe/unsubscribe theo mã).
- `worker`: **matcher** (khớp lệnh giả lập theo nến 1m, dùng chung `packages/trading-core` với API), **risk** phái sinh (cảnh báo/đóng vị thế bắt buộc), **notifier** (in-app, email, Telegram, Web Push), job EOD giao dịch (T+2, MTM, cổ tức, đáo hạn) do Dagster gọi.
- `web`: SPA.

**Hợp đồng giữa hai plane = schema Postgres + schema message Redis**, được quản lý tập trung (xem §12, `packages/contracts`). Migration DB dùng một công cụ trung lập ngôn ngữ (**dbmate**, file `.sql` thuần) để cả Python và TS không ai "sở hữu ngầm" schema.

### 4.3 Tại sao không microservices / Kafka?

| Thứ "người lớn" dùng | Tại sao chưa cần | Khi nào cần |
|---|---|---|
| Kafka | Redis Streams có consumer group, ack, replay giới hạn — đủ cho ~vài nghìn msg/s. Bronze Parquet đóng vai trò log vĩnh viễn để replay. | > 50k msg/s bền vững hoặc cần nhiều team độc lập đọc cùng log → **Redpanda** (tương thích Kafka API, 1 binary). |
| Microservices | Một dev, một máy. Chi phí mạng, deploy, tracing vượt xa lợi ích. | Khi một module cần scale khác hẳn phần còn lại (thường là WS gateway — tách đầu tiên). |
| Hadoop/Spark | Toàn bộ lịch sử 1 phút của VN ~ vài chục GB Parquet → DuckDB trên laptop xử lý được. | Không cần trong phạm vi dự án. |
| ClickHouse | Timescale continuous aggregates + compression đủ cho ~1.600 mã. | Khi lưu tick-level nhiều năm và cần query ad-hoc dưới 100 ms trên hàng tỷ dòng. |

---

## 5. Data Engineering

### 5.1 Nguồn dữ liệu (đã chốt, chi phí 0 đồng)

| Loại | Chính | Dự phòng / đối chiếu | Ghi chú / rủi ro |
|---|---|---|---|
| Realtime VN | **DNSE LightSpeed** market data (WebSocket `wss://ws-openapi.dnse.com.vn/v1/stream`, server push) | **SSI FastConnect Data** (SignalR) | Mở tài khoản miễn phí. Điều khoản thường **chỉ dùng cá nhân / không phân phối lại** → phù hợp đồ án; xem lại nếu thương mại hóa. |
| OHLCV lịch sử | **DNSE LightSpeed REST** (`GET /price/ohlc`, 50.000 request/giờ) | **SSI FastConnect Data** (`DailyOhlc`, cần IP cố định đã đăng ký) | vnstock đã bị gỡ khỏi PyPI (11/2026). API chính thức, cần tài khoản chứng khoán; độ sâu lịch sử cần kiểm chứng. |
| BCTC | Vietcap (API công khai không chính thức, ADR-25) | — | DNSE/SSI không có BCTC; số cổ phiếu đối chiếu `ListedShare` của SSI. |
| Sự kiện DN | DNSE `/market/corporate-actions` | — | `docs/superpowers/notes/p3-corporate-actions-sources.md` |
| Chỉ số VN (VN-Index, VN30, HNX-Index) | DNSE (realtime và lịch sử, `type=INDEX`) | SSI | Benchmark cho dashboard. |
| Benchmark quốc tế, tỷ giá | **Yahoo Finance** (`yfinance`, batch hằng ngày) | — | Không dùng Yahoo cho realtime: không có API chính thức, phủ mã VN kém, bị rate-limit 429. |
| Dev / test 24/7 | **Replay simulator** + **Binance public WS** (crypto) | — | Có luồng tick thật ngoài giờ giao dịch VN. |

**Bắt buộc: lớp adapter nguồn (`SourceAdapter`)** — mỗi nguồn là một plugin chuyển đổi về schema chung. Khi một nguồn chết, đổi adapter, không đổi pipeline.

**Replay simulator** (khuyến nghị mạnh): một adapter đọc tick/bar lịch sử từ Parquet và phát lại với tốc độ ×1/×10/×60 vào cùng Redis Stream. Lợi ích:
- Phát triển và demo **ngoài giờ giao dịch** (thị trường chỉ mở ~4,5 giờ/ngày, nghỉ cuối tuần).
- Kiểm thử tích hợp có thể lặp lại (deterministic) cho alert và paper trading.
- Load test bằng cách tăng tốc độ phát lại.

### 5.2 Luồng realtime

```mermaid
sequenceDiagram
  participant S as Nguồn (SSI/DNSE/Replay)
  participant I as ingestor
  participant X as Redis Stream "md:ticks"
  participant P as stream-processor
  participant B as Redis PubSub
  participant G as WS gateway
  participant C as Trình duyệt

  S->>I: tick thô
  I->>I: validate + chuẩn hóa (symbol, price, vol, ts)
  I->>X: XADD md:ticks (MAXLEN ~ 2M)
  Note over X: consumer group "archiver" → Parquet bronze mỗi 5 phút
  X->>P: XREADGROUP (group processor)
  P->>P: cập nhật bar 1m đang mở + indicator tạm
  P->>B: PUBLISH q:{sym} (gộp ≤ 1 lần/giây/mã)
  P->>P: khi bar đóng: ghi Postgres, đánh giá alert, khớp lệnh chờ
  B->>G: message
  G->>C: frame gộp theo client (≤ 1 frame/giây)
```

Các quyết định quan trọng:
- **Gộp (coalescing) ở hai tầng**: processor chỉ phát quote mới nhất của mỗi mã tối đa 1 lần/giây; gateway gom tất cả mã một client đang theo dõi vào **một frame/giây**. Mắt người không đọc nhanh hơn thế, và điều này giảm 10–100 lần băng thông + CPU (chính là vấn đề lag mà báo cáo nêu ở FireAnt và SSI iBoard giờ cao điểm).
- **Thời gian sự kiện vs thời gian xử lý**: bar được dựng theo `ts` của sàn, không theo đồng hồ server. Tick trễ (late) trong ngưỡng 5 giây vẫn cập nhật bar; muộn hơn → ghi log và để batch cuối ngày sửa.
- **Bar cuối ngày từ batch là nguồn sự thật**: realtime cho tốc độ, batch EOD (end-of-day) đối chiếu với dữ liệu chính thức và ghi đè. Đây là mô hình **Lambda thu nhỏ**.

### 5.3 Medallion layers

| Layer | Nơi lưu | Nội dung | Tính chất |
|---|---|---|---|
| **Bronze** | R2: `bronze/{source}/{dataset}/dt=YYYY-MM-DD/*.parquet` | Tick thô, response JSON thô của API lịch sử/BCTC | Append-only, bất biến, giữ vĩnh viễn (rẻ) |
| **Silver** | Postgres (Timescale) + R2 Parquet | `ohlcv_1m`, `ohlcv_1d` đã làm sạch, chống trùng, theo lịch giao dịch; `corporate_actions`; `financial_statements` chuẩn hóa | Có kiểu dữ liệu, khóa chính, đã kiểm tra chất lượng |
| **Gold** | Postgres | `indicators_daily`, `screener_snapshot`, `portfolio_nav_daily`, `benchmark_daily` | Sẵn sàng phục vụ API, tối ưu cho đọc |

### 5.4 Batch jobs (lịch theo giờ Việt Nam)

| Job | Lịch | Việc làm |
|---|---|---|
| `refresh-daily` | sau 15:30 ngày giao dịch (chạy trước 15:30 thì bỏ qua nến ngày chạy) | Tải cửa sổ 10 ngày gần nhất → so `close` với DB, nếu đổi thì ghi `adjustment_events` và tải lại toàn bộ lịch sử mã → upsert silver; lưu nến ngày chạy vào `ohlcv_1d_raw`. |
| `corporate_actions` | 16:00 hằng ngày | Tải thông tin sự kiện DN mới (cổ tức, phát hành thêm) để tham chiếu; giá điều chỉnh do nguồn trả và được phát hiện bởi `refresh-daily` (§5.5). |
| `indicators_daily` | sau `refresh-daily`; bắt buộc chạy `compute-indicators` khi `refresh-daily` báo mã bị điều chỉnh | SMA/EMA/RSI/MACD trên nến ngày đã điều chỉnh. |
| `fundamentals` | 1 lần/ngày (dữ liệu đổi theo quý) | Tải BCTC → chuẩn hóa → tính EPS TTM, ROE, BVPS. |
| `screener_snapshot` | sau 2 job trên + mỗi phút trong phiên cho các trường phụ thuộc giá | Ghép fundamentals + indicators + giá → bảng gold. |
| `portfolio_nav` | 15:45 | Chụp NAV mọi danh mục giả lập + benchmark. |
| `data_quality` | sau mỗi job | Gap theo lịch giao dịch, giá ngoài biên độ, volume âm, OHLC sai quan hệ (low ≤ open,close ≤ high), trùng khóa. |
| `compact_bronze` | 02:00 | Gộp file Parquet nhỏ thành file theo ngày; xóa tick quá 30 ngày khỏi Postgres (nếu có lưu). |
| `backup` | 03:00 | `pg_dump` / WAL archiving → R2. |

**Orchestration theo giai đoạn:**
1. **Giai đoạn 1:** `APScheduler` trong một process Python + bảng `job_runs` (trạng thái, thời lượng, số dòng) để theo dõi. Rẻ nhất.
2. **Giai đoạn 2:** **Dagster OSS** — mô hình *software-defined assets* khớp tự nhiên với medallion, có UI lineage, backfill theo partition ngày, sensor. Đây là kỹ năng DE có giá trị cao để học; chi phí chỉ là 1 container ~300–500 MB RAM.

**Biến đổi:** dbt (adapter `dbt-postgres` cho silver→gold trong Postgres; `dbt-duckdb` cho phân tích trên Parquet). dbt tests (`not_null`, `unique`, `accepted_range`, test tự viết cho gap lịch giao dịch) là lớp data quality đầu tiên.

### 5.5 Giá điều chỉnh (adjusted price)

DNSE chỉ trả giá điều chỉnh lùi (back-adjusted), nên hệ thống hiển thị **chỉ giá điều chỉnh** và không tự tính hệ số:
- `ohlcv_1d` giữ giá điều chỉnh theo nguồn. Job `refresh-daily` (chạy sau 15:30) tải cửa sổ gần nhất và so `close` các ngày trước ngày chạy với DB bằng so sánh chính xác; nếu khác, nguồn đã điều chỉnh lại → ghi `adjustment_events(symbol, detected_on, ref_date, old_close, new_close, factor)` và tải lại toàn bộ lịch sử mã đó.
- Giá gốc được lưu từ 2026-11-23 trong `ohlcv_1d_raw`: nến của ngày chạy, chỉ khi chạy sau 15:30, `ON CONFLICT DO NOTHING`.
- Không có `ohlcv_1d_adjusted` do dbt dựng, không có `?adjusted=true|false`. Chỉ báo tính trên giá điều chỉnh.
- Chạy `refresh-daily` trước 15:30 thì bỏ qua nến của ngày chạy: chỉ tải và lưu đến ngày hôm trước, nên nến đang hình thành không bao giờ vào `ohlcv_1d`.

### 5.6 Dung lượng ước tính

| Dữ liệu | Ước tính | Ghi chú |
|---|---|---|
| Bar 1 phút | ~1.600 mã × ~270 phút ≈ **430k dòng/ngày** ≈ 110M dòng/năm | Timescale compression ~10× → vài GB/năm. Giữ 1–2 năm nóng trong Postgres, còn lại ở Parquet. |
| Nến ngày | ~1.600 × 250 ≈ 400k dòng/năm | Rất nhỏ, giữ toàn bộ lịch sử. |
| Tick khớp lệnh | ước lượng 1–3M tick/ngày (cần đo thực tế) | **Không lưu trong Postgres**. Chỉ Parquet trên R2 (~10–30 MB/ngày nén). |
| BCTC | ~1.600 mã × 4 quý × vài trăm chỉ tiêu | Vài trăm MB tổng. |

→ Toàn bộ hệ thống nằm gọn trong **free tier 10 GB của R2** trong năm đầu và một VPS 40–80 GB đĩa.

### 5.7 Đặc tả truyền tải dữ liệu (ĐÃ CHỐT)

Dữ liệu đi qua **3 chặng**, mỗi chặng có hợp đồng riêng:

```
[Chặng 1] Nguồn ──adapter──► ingestor        (schema Tick chuẩn)
[Chặng 2] ingestor ──Redis──► processor/archiver/gateway   (stream + pub/sub + hash)
[Chặng 3] gateway ──WebSocket──► trình duyệt (giao thức v1)  + REST cho lịch sử
```

**Nguyên tắc xuyên suốt (ADR-12):**
- **Dữ liệu thị trường là *state*:** chỉ bản mới nhất có giá trị → được phép gộp, bỏ frame trung gian, không cần gửi lại.
- **Sự kiện người dùng là *event*** (lệnh khớp, alert bắn, watchlist đổi): **REST/Postgres là nguồn sự thật**, WebSocket chỉ là "chuông báo". Mất frame thì client tự đồng bộ lại qua REST khi kết nối lại → không cần giao thức tin cậy phức tạp.

#### 5.7.1 Chặng 1 — Nguồn → ingestor

| Adapter | Giao thức | Vai trò |
|---|---|---|
| `dnse` | WebSocket LightSpeed (HMAC API key; kênh `tick_extra.G1`, `market_index`, `session`, `security_definition`; tối đa 200 cặp kênh×mã/kết nối, 10 kết nối/key, kết nối sống tối đa 8 giờ, không snapshot khi subscribe) | **Active** trong giờ giao dịch |
| `ssi` | SignalR streaming | **Standby** (đã kết nối, không publish) |
| `rest_poll` | Poll REST `/price/{symbol}/trades` (khớp lệnh thật, có chiều mua/bán), chu kỳ ≥ 5 giây và tăng theo số mã vì giới hạn 10.000 request/giờ | Dự phòng cuối cùng (chế độ suy giảm), chỉ cho danh mục theo dõi |
| `replay` | Đọc Parquet bronze, tốc độ ×1/×10/×60 | Dev, demo, load test |
| `binance` | WebSocket công khai | Dev/test 24/7 |

**Failover active–standby** (không chạy 2 nguồn song song để tránh đếm trùng khối lượng):
- Trong phiên, nếu nguồn active **không có tick nào trong 30 giây** hoặc mất kết nối → chuyển standby lên active, ghi event `sys:source_switch`, bắn cảnh báo vận hành.
- Nguồn chính phục hồi ổn định ≥ 2 phút → chuyển về (có hysteresis, tránh bật qua lại).
- Ngoài phiên (theo `trading_calendar` + giờ phiên): không coi im lặng là lỗi.
- Khử trùng tại ranh giới chuyển nguồn bằng khóa `(sym, ts, px, vol)` trong cửa sổ 10 giây; batch EOD là nguồn sự thật cuối cùng (§5.2). Với DNSE, nhiều lệnh khớp giống hệt nhau có thể cùng mili giây (ATO/ATC) nên khóa này gộp nhầm; dùng `(sym, seq)` với `seq` = `totalVolumeTraded` lũy kế của nguồn (spike 2026-11-24).

**Schema `Tick` chuẩn v1** (định nghĩa trong `packages/contracts`, sinh ra type cho cả TS và Python):

```json
{ "v": 1, "src": "dnse", "sym": "FPT", "ts": 1763620215123,
  "px": 125300, "vol": 1500, "side": "B", "seq": 88123 }
```

| Trường | Kiểu | Ý nghĩa |
|---|---|---|
| `ts` | int, epoch **ms UTC**, giờ sàn | Thời gian sự kiện (không phải giờ nhận) |
| `px` | **int** | Giá × 10^`price_scale` của mã (VND: scale 0; chỉ số: 2; crypto: 8) — không dùng float (ADR-14) |
| `vol` | int | Khối lượng khớp của tick (không phải lũy kế) |
| `side` | `B` \| `S` \| `U` | Chủ động mua/bán/không rõ |
| `seq` | int | Số thứ tự từ nguồn nếu có (phát hiện mất gói). DNSE không có số thứ tự; dùng khối lượng lũy kế `totalVolumeTraded` |

Ngoài `Tick` còn `Book` (top 3 giá mua/bán, đổi khi nguồn cung cấp), `IndexTick` và `SessionEvent` (`ATO`, `CONT`, `BREAK`, `ATC`, `CLOSED`).

#### 5.7.2 Chặng 2 — Bus nội bộ (Redis/Valkey)

| Khóa | Kiểu | Ghi bởi | Đọc bởi | Ghi chú |
|---|---|---|---|---|
| `md:ticks` | Stream, `MAXLEN ~ 2000000` | ingestor | group `processor`, group `archiver` | At-least-once (ack sau khi xử lý). Khi cần scale: `md:ticks:{p}` theo hash(sym) |
| `md:bars:1m` | Stream | processor (khi bar đóng) | alert/matching (in-process), job khác | |
| `quote:{sym}` | Hash | processor | gateway (snapshot), API đặt lệnh | Giá, thay đổi, KL lũy kế, trần/sàn/tham chiếu, top book |
| `bar1m:{sym}` | Hash | processor | gateway (snapshot nến đang chạy) | |
| `q:{sym}` | Pub/Sub | processor, **≤ 1 lần/giây/mã** | gateway | Đã gộp |
| `bar:{sym}:1m` | Pub/Sub | processor, ≤ 1 lần/giây | gateway | Nến 1m đang hình thành + khi đóng |
| `idx:{code}` | Pub/Sub | processor | gateway | VNINDEX, VN30, HNXINDEX |
| `sys:session` | Pub/Sub | ingestor | gateway, processor | Trạng thái phiên, chuyển nguồn |
| `user:{id}` | Pub/Sub | API, processor, notifier | gateway | Lệnh khớp, alert bắn, watchlist đổi — chỉ là "chuông báo" |

> **2026-11-28:** processor giảm khoảng phát `q:`/`idx:`/`bar:` (đang hình thành) xuống **≤ 1 lần/250 ms/kênh** (`PUBLISH_INTERVAL_MS`); gateway giữ 1 frame/giây/kết nối. Hai tầng gộp 1 giây nối tiếp đo được p95 1,84 s, vượt SLO §5.7.5; sau thay đổi p95 1,24 s (`docs/superpowers/notes/p2-latency.md`).

**Archiver**: consumer group riêng gom tick thành Parquet mỗi **5 phút hoặc 50.000 dòng**, upload R2, **chỉ ack sau khi upload thành công** → không mất dữ liệu khi crash (có thể trùng, silver khử trùng).

#### 5.7.3 Chặng 3 — Gateway → trình duyệt (WebSocket v1)

**Kết nối:** `wss://<domain>/ws?v=1`, qua Cloudflare proxy. Xác thực bằng session cookie sẵn có. **Khách chưa đăng nhập vẫn xem được dữ liệu thị trường**; kênh `user` chỉ mở khi đã đăng nhập.

**Client → server:**

```json
{ "op": "sub",   "ch": ["q:FPT", "q:VNM", "bar:FPT:1m", "idx:VNINDEX"] }
{ "op": "unsub", "ch": ["q:VNM"] }
{ "op": "ping",  "t": 1763620215000 }
```

**Server → client:**

| `t` | Khi nào | Nội dung |
|---|---|---|
| `hello` | Ngay sau kết nối | `{sid, server_ts, session:"CONT", limits:{max_ch:200}}` |
| `snap` | Ngay sau mỗi `sub` | Trạng thái hiện tại của từng kênh, đọc từ Redis hash — client hiển thị ngay, không chờ tick |
| `q` | Frame gộp, **1 lần/giây** | `{"t":"q","ts":…, "d":[["FPT",125300,1200,0.97,3812400], …]}` — mảng `[sym, px, chg, chg_pct, vol_lũy_kế]`, nhỏ hơn object ~40% |
| `bar` | ≤ 1 lần/giây/kênh | `{"t":"bar","ch":"bar:FPT:1m","b":[t,o,h,l,c,v],"closed":false}` |
| `evt` | Khi có sự kiện riêng | `{"t":"evt","kind":"order_filled","id":"…"}` → client gọi REST lấy chi tiết |
| `sys` | Đổi phiên, chuyển nguồn, bảo trì | `{"t":"sys","session":"ATC"}` |
| `pong` / `err` | | `err` có `code` (`bad_channel`, `too_many_channels`, `rate_limited`) |

**Giới hạn & vận hành:**

| Tham số | Giá trị | Lý do |
|---|---|---|
| Kênh tối đa / kết nối | 200 | Bảng giá + vài biểu đồ là đủ |
| Kết nối tối đa / người dùng | 5 | Nhiều tab/thiết bị |
| Tốc độ lệnh `sub/unsub` | 20/giây | Chống lạm dụng (bài học SSI) |
| Heartbeat | Client `ping` 25 giây; server đóng nếu im lặng 60 giây | Cloudflare cắt WS nhàn rỗi ~100 giây |
| Reconnect | Backoff 1 → 2 → 4 … tối đa 30 giây, có jitter ±30% | Tránh "thundering herd" khi server restart |

**Sau khi reconnect** (client tự làm, không cần server nhớ gì):
1. Gửi lại `sub` toàn bộ kênh → nhận `snap` → bảng giá đúng ngay.
2. Biểu đồ: gọi `GET /api/v1/bars?…&from=<ts nến cuối client có>` để lấp khoảng trống.
3. Dữ liệu người dùng: gọi lại REST (danh mục, lệnh, alert) — vì `evt` có thể đã bị lỡ.

**Backpressure** (client mạng yếu không được làm chậm server):
- Nếu `bufferedAmount` của socket > **1 MB**: bỏ qua frame `q`/`bar` cho client đó (state — frame sau sẽ mang giá mới nhất).
- Nếu vẫn > **4 MB** sau 10 giây: đóng kết nối mã `4008`; client reconnect và nhận `snap`.

**Mã hóa:** JSON. Chuyển MessagePack (`?enc=msgpack`) **chỉ khi** đo thấy băng thông ra > 50% giới hạn của VPS.

**Vì sao không SSE?** SSE một chiều; mỗi lần đổi mã theo dõi phải gọi REST riêng, và trình duyệt giới hạn số kết nối HTTP/1.1. WebSocket gom sub/unsub + dữ liệu vào một kết nối.

#### 5.7.4 REST đi kèm (dữ liệu không realtime)

| Endpoint | Dùng cho | Cache |
|---|---|---|
| `GET /api/v1/bars?symbol&tf&from&to` | Nến lịch sử, lấp khoảng trống | Range kết thúc trước hôm nay: `public, max-age=86400` (Cloudflare); hôm nay: `no-store` |
| `GET /api/v1/quotes?symbols=FPT,VNM` | Snapshot cho trang không mở WS (SEO, chia sẻ link) | `max-age=1` |
| `GET /api/v1/symbols` | Danh mục mã, `price_scale`, sàn, ngành | `max-age=3600` + ETag |
| `GET /api/v1/session` | Trạng thái phiên, lịch giao dịch | `max-age=5` |

#### 5.7.5 SLO & đo lường

| Chỉ số | Mục tiêu | Cách đo |
|---|---|---|
| Độ trễ nguồn → trình duyệt (p95) | **≤ 1,5 giây** (gồm ≤ 1 giây gộp) | `ts` gốc trong frame; client gửi mẫu độ trễ về `/api/v1/telemetry` (1% phiên) |
| Lag consumer group `processor` | < 2 giây | `XINFO GROUPS` → Prometheus |
| Thời gian failover nguồn | < 45 giây | Event `sys:source_switch` |
| Mất tick (theo `seq`) | < 0,1%/ngày | Đếm khoảng trống `seq`, đối chiếu batch EOD |
| Độ tươi nến ngày sau đóng cửa | ≤ 16:00 | `job_runs` |

---

## 6. Mô hình dữ liệu (rút gọn)

```sql
-- Danh mục tham chiếu
symbols(symbol PK, exchange, name, industry_code, company_type, listed_shares, status)
trading_calendar(date PK, exchange, is_trading_day, note)
market_rules(exchange, effective_from, price_band_pct, lot_size, tick_size_table JSONB)

-- Time-series (Timescale hypertable)
ohlcv_1m(symbol, ts, open, high, low, close, volume, value)           -- PK(symbol, ts)
ohlcv_1d(symbol, date, open, high, low, close, volume, value, source)  -- PK(symbol, date)
-- 5m/15m/1h/1W = continuous aggregates từ ohlcv_1m / ohlcv_1d
corporate_actions(id, symbol, ex_date, type, ratio, cash_amount)
adj_factors(symbol, date, factor)

-- Fundamentals (silver)
financial_statements(symbol, period, period_type, statement, item_code, value, company_type)
-- Gold
indicators_daily(symbol, date, sma20, sma50, sma200, ema12, ema26, rsi14, macd, macd_signal, macd_hist)
screener_snapshot(symbol, as_of, price, market_cap, pe, pb, roe, eps_ttm, rsi14,
                  above_sma200, golden_cross_5d, macd_cross_up, vol_ratio_20d, ...)
benchmark_daily(index_code, date, close)

-- OLTP
users(id, email, password_hash, created_at, email_verified_at, settings JSONB)
watchlists(id, user_id, name, version) / watchlist_items(watchlist_id, symbol, position)
paper_accounts(id, user_id, base_currency, initial_cash, created_at)
orders(id, account_id, symbol, side, type, qty, limit_price, status, client_order_id UNIQUE,
       placed_at, session, reject_reason)
fills(id, order_id, qty, price, fee, tax, filled_at)
ledger_entries(id, account_id, ts, kind, cash_delta, symbol, qty_delta, ref_id)  -- sổ cái bất biến
positions(account_id, symbol, qty_total, qty_sellable, avg_cost)                 -- projection từ ledger
portfolio_nav_daily(account_id, date, cash, market_value, nav, net_flow, twr_index)

alerts(id, user_id, symbol, timeframe, condition JSONB, mode, cooldown_sec, status, last_fired_at)
alert_events(id, alert_id, bar_ts, payload, UNIQUE(alert_id, bar_ts))           -- chống bắn trùng
notification_outbox(id, user_id, channel, template, payload, status, attempts, next_attempt_at)
saved_screens(id, user_id, name, filter JSONB, notify_on_change BOOL)
job_runs(id, job, partition, started_at, finished_at, status, rows, error)
```

---

## 7. Thiết kế từng module

### M1. Market Data Realtime

Đặc tả đầy đủ (nguồn, bus nội bộ, giao thức WebSocket, backpressure, reconnect) nằm ở **§5.7 — nguồn sự thật duy nhất**, không lặp lại ở đây.

### M2. Historical Data API (theo mô hình TradingView Datafeed)

- `GET /api/v1/bars?symbol=FPT&tf=1D&from=&to=` → mảng cột (`t[], o[], h[], l[], c[], v[]`), đúng kiểu "phản hồi dạng bảng" của UDF.
- Khung lớn (5m…1W) đọc từ **continuous aggregates** — không tính lúc request.
- **Cache:** nến ngày quá khứ là bất biến → `Cache-Control: public, max-age=86400` qua Cloudflare CDN (miễn phí) cho range kết thúc trước hôm nay. Phần lớn tải đọc lịch sử sẽ không chạm tới server.
- **Phân trang lùi:** client yêu cầu thêm dữ liệu khi cuộn trái (giống Yahoo nạp dần độ phân giải).

### M3. Indicator Engine

**Vấn đề:** cần chỉ số ở 3 nơi — biểu đồ (client), screener (batch), alert (stream).

**Giải pháp:**
- **Python là nguồn sự thật** cho mọi chỉ số được lưu hoặc dùng để ra quyết định (screener, alert). Dùng `polars`/`numpy` cho batch; một lớp **incremental** cho stream:
  - SMA: ring buffer n phần tử, giữ tổng chạy → O(1)/bar.
  - EMA: `ema = α·x + (1−α)·ema_prev`, `α = 2/(n+1)` → O(1), chỉ cần lưu 1 số.
  - RSI (Wilder): giữ `avg_gain`, `avg_loss` làm mượt với `1/n` → O(1).
  - MACD: EMA12, EMA26, rồi EMA9 của hiệu → 3 trạng thái.
- **State của indicator tăng dần** không được snapshot: khi khởi động lại, processor đọc ~600 nến 1m gần nhất mỗi mã để tính lại (vài giây ở quy mô VN). Lưu ý **warm-up**: EMA/RSI cần ≥ 3–5×n bar để hội tụ — khởi tạo từ lịch sử, không từ bar đầu tiên của ngày.
- **Client (TypeScript)** tính lại chỉ số cho hiển thị (nhanh, không tốn request) bằng một thư viện nhỏ tự viết trong `packages/indicators-ts`.
- **Chống lệch giữa hai implementation:** file **golden test vectors** (`packages/contracts/fixtures/indicators/*.json` — input OHLCV + output mong đợi) được **cả test Python và test TS** dùng chung. Lệch ở chữ số thập phân thứ 6 là fail CI.

### M4. Paper Trading

**Mô hình sổ cái (ledger):** mọi thay đổi tiền/cổ phiếu là một `ledger_entry` bất biến; `positions` và số dư là **projection** tính từ ledger. Kết quả: kiểm toán được, sửa lỗi bằng bút toán đảo, không bao giờ "tiền tự sinh".

**Vòng đời lệnh:**

```mermaid
stateDiagram-v2
  [*] --> PendingValidation
  PendingValidation --> Rejected: sai bước giá / ngoài biên độ / sai lô / không đủ tiền hoặc CP khả dụng / ngoài phiên
  PendingValidation --> Open: hợp lệ, phong tỏa tiền hoặc CP
  Open --> Filled: điều kiện khớp thỏa
  Open --> PartiallyFilled: khớp một phần (giới hạn theo volume thật)
  PartiallyFilled --> Filled
  Open --> Cancelled: người dùng hủy
  Open --> Expired: hết phiên (lệnh ngày)
  PartiallyFilled --> Cancelled
  Filled --> [*]
```

**Quy tắc khớp giả lập (đơn giản nhưng trung thực):**
- **LO (limit):** mua khớp khi giá khớp thị trường ≤ giá đặt; bán khi ≥. Giá khớp = giá đặt (bảo thủ).
- **MP/market:** khớp tại giá khớp gần nhất ± trượt giá cấu hình (ví dụ 0,1%).
- **Giới hạn thanh khoản:** khối lượng khớp mỗi bar ≤ x% (ví dụ 10%) volume thật của bar đó → tránh ảo tưởng "mua 1 triệu cổ phiếu mã thanh khoản thấp".
- **ATO/ATC:** khớp tại giá mở/đóng cửa chính thức.
- **T+2:** khi khớp mua, `qty_total` tăng ngay, `qty_sellable` chỉ tăng khi tới ngày T+2 theo `trading_calendar` (job đầu ngày).
- **Phí/thuế** ghi thành bút toán riêng.
- **Idempotency:** `client_order_id` unique → bấm 2 lần không tạo 2 lệnh.
- Việc khớp lệnh chạy trong **`worker/matcher` (TS)**, xét LO mỗi khi nến 1m đóng; lệnh mới được validate trong **API** — cả hai dùng chung `packages/trading-core` (ADR-15, ADR-16). Thiết kế đầy đủ: technical-design §4.4.

### M5. Alert Engine

**Ngôn ngữ điều kiện (JSON, lưu trong `alerts.condition`):**

```json
{
  "all": [
    { "left": {"ind": "sma", "n": 50}, "op": "crosses_above", "right": {"ind": "sma", "n": 200} },
    { "left": {"ind": "rsi", "n": 14}, "op": "<", "right": {"const": 70} }
  ]
}
```

- Toán tử: `>`, `<`, `crosses_above`, `crosses_below`, `pct_change_gt` (biến động %), `vol_ratio_gt`.
- **Giới hạn whitelist** chỉ báo và tham số (n ≤ 200…) → không bao giờ thực thi code người dùng (tránh vấn đề sandbox Pine Script mà báo cáo nêu).
- **Khi nào đánh giá:** mặc định **khi bar đóng** (1m, hoặc 1D cuối phiên) — loại bỏ cảnh báo giả do nhiễu tick. Tùy chọn "giá chạm ngưỡng" đánh giá theo tick cho alert giá đơn giản.
- **Phát hiện "cắt" (cross):** so sánh trạng thái bar trước và bar hiện tại — cần lưu giá trị trước trong state.
- **Index theo mã:** `dict[symbol] -> list[alert]` trong RAM; mỗi bar đóng của một mã chỉ đánh giá alert của mã đó.
- **Chống trùng:** `alert_events UNIQUE(alert_id, bar_ts)` + `cooldown_sec` + chế độ `once | every_bar | once_per_day`.
- **At-least-once + idempotent:** ghi `alert_events` và `notification_outbox` trong **cùng một transaction** (transactional outbox) → không bao giờ "đã bắn nhưng không gửi" hay "gửi nhưng không ghi nhận".
- **Đồng bộ CRUD:** API ghi alert vào Postgres rồi `PUBLISH alerts.changed {id}`; processor nạp lại alert đó. Khi khởi động, processor nạp toàn bộ alert active.

### M6. Notification (Email)

- **Module notifier trong `apps/worker`** (TS) poll bảng `notifications` / `notification_deliveries` (technical-design §4.6) bằng `SELECT … FOR UPDATE SKIP LOCKED` (hoặc pg-boss) → không cần thêm message queue.
- **Retry** với exponential backoff, `attempts` tối đa 5 → trạng thái `dead` để xem lại.
- **Tiết kiệm quota free tier:**
  - **Digest:** nếu một người dùng có > N alert trong 5 phút → gộp thành một email.
  - Giới hạn số email/người/ngày (cấu hình).
  - Mặc định ưu tiên **thông báo in-app** (miễn phí, qua chính WebSocket đang mở); email cho những gì người dùng chọn.
- **Provider abstraction:** interface `EmailSender` với `ResendSender`, `BrevoSender`, `SmtpSender` (Gmail SMTP dev) — đổi provider bằng biến môi trường.
- **Bắt buộc:** xác thực email khi đăng ký, link hủy đăng ký trong mọi email, cấu hình SPF/DKIM/DMARC cho domain (miễn phí qua Cloudflare DNS) để không vào spam.
- Mở rộng sau (gần như miễn phí): **Telegram bot**, **Web Push** (VAPID, không cần dịch vụ trả phí).

### M7. Screener

- **Bảng gold `screener_snapshot`** (một dòng/mã, ~1.600 dòng) chứa sẵn mọi trường lọc. Truy vấn trên 1.600 dòng trong Postgres mất vài ms — **không cần search engine, không cần OLAP cube**.
- **Trường phụ thuộc giá** (vốn hóa = giá × CP lưu hành; P/E = giá / EPS TTM; P/B) được refresh mỗi phút trong phiên bằng một `UPDATE … FROM` từ giá mới nhất; trường cơ bản (ROE, EPS) refresh theo ngày.
- **Tín hiệu kỹ thuật** được tính sẵn dưới dạng cột boolean/số: `above_sma200`, `golden_cross_5d`, `macd_cross_up`, `rsi14`, `vol_ratio_20d`.
- **Bộ lọc** gửi lên là JSON DSL (cùng phong cách alert) → backend biên dịch sang SQL **có tham số**, chỉ cho phép cột trong whitelist → an toàn SQL injection.
- **Kết hợp alert + screener:** `saved_screens.notify_on_change` → job so sánh tập kết quả hôm nay vs hôm qua, gửi "Mã mới vào bộ lọc của bạn: …". Tái sử dụng hoàn toàn hạ tầng outbox.
- **Chuẩn hóa BCTC** (bài học VietStock): `company_type ∈ {bank, securities, insurance, general}` quyết định cách tính ROE/biên lợi nhuận; ngân hàng không có "doanh thu thuần" theo nghĩa thông thường → screener hiển thị chỉ tiêu phù hợp hoặc `null`, không bịa số.

### M8. Personal Dashboard & so sánh hiệu suất

- **Watchlist** đồng bộ server-first (bài học FireAnt): mỗi thay đổi tăng `version`; client gửi `If-Match: version`; xung đột → server trả bản mới nhất. Thay đổi được đẩy qua WebSocket tới các tab/thiết bị khác của cùng người dùng.
- **Danh mục giả lập so với chỉ số:**
  - Job `portfolio_nav` chụp NAV hằng ngày.
  - **Time-Weighted Return (TWR)** để loại bỏ ảnh hưởng nạp/rút tiền ảo: `r_t = (NAV_t − flow_t) / NAV_{t−1} − 1`, `twr_index_t = twr_index_{t−1} × (1 + r_t)`.
  - Chuẩn hóa VN-Index/VN30 về 100 tại ngày bắt đầu → vẽ chung trục.
  - Chỉ số thống kê (lớp gold): tổng lợi nhuận, CAGR, **max drawdown**, độ biến động năm hóa, **Sharpe** (lãi phi rủi ro cấu hình, ví dụ lãi tiền gửi), **beta** so với VN-Index, phân bổ theo ngành.
  - Trong phiên: NAV tạm tính = tiền + Σ qty × giá mới nhất (tính ở client từ dữ liệu WS, không tốn server).
- **Widget cá nhân hóa:** layout lưu trong `users.settings` JSONB (react-grid-layout), không cần bảng riêng.

---

## 8. Tech stack & chi phí

| Lớp | Lựa chọn | Lý do | Chi phí |
|---|---|---|---|
| Frontend | React 19 + Vite + TypeScript, TanStack Query/Router, Tailwind | Repo đã có preset ESLint React; SPA host tĩnh miễn phí | 0 |
| Biểu đồ | **Lightweight Charts** (TradingView, Apache-2.0) | Canvas, nhẹ, chuẩn ngành (bài học Yahoo/TradingView). Cần ghi attribution theo giấy phép. | 0 |
| Biểu đồ dashboard | Recharts hoặc ECharts | Biểu đồ so sánh hiệu suất, phân bổ | 0 |
| API + WS | Node 22, **Fastify** + `@fastify/websocket`, Zod | Nhẹ, nhanh, schema validation | 0 |
| Data plane | Python 3.12, **uv**, polars, duckdb, redis-py, pydantic | Hệ sinh thái DE/tài chính | 0 |
| Transform | **dbt-core** (+ dbt-postgres, dbt-duckdb) | Kỹ năng DE chuẩn ngành | 0 |
| Orchestration | **Dagster OSS** từ P1 (P0: CLI + cron) | Xem §5.4 | 0 |
| DB | **PostgreSQL 16 + TimescaleDB** (community) | Một DB cho tất cả; free self-host | 0 |
| Bus/cache | **Valkey** (fork mã nguồn mở của Redis) | Pub/Sub + Streams + cache | 0 |
| Object storage | **Cloudflare R2** | 10 GB free, egress miễn phí | 0 (năm đầu) |
| Migration | **dbmate** | SQL thuần, trung lập ngôn ngữ | 0 |
| Auth | Tự làm: Argon2id + session cookie httpOnly (lưu Postgres/Redis) | Tránh khóa chân SaaS; học được bảo mật cơ bản | 0 |
| Email | Resend (free ~3.000/tháng) / Brevo (free ~300/ngày) — kiểm tra lại hạn mức | Qua interface, đổi được | 0 |
| Reverse proxy/TLS | **Caddy** | HTTPS tự động | 0 |
| CDN/DNS/WAF | **Cloudflare free** | Cache nến lịch sử, chống DDoS cơ bản, proxy WebSocket | 0 |
| Hosting SPA | Caddy trên VPS, cùng origin với API; Cloudflare cache asset | Cookie phiên đơn giản, không CORS | 0 |
| VPS | Dev/demo: laptop + Cloudflare Tunnel. Production: Hetzner CAX21 (ARM 4 vCPU / 8 GB) **hoặc** VPS Việt Nam 8 GB | Xem bên dưới | 0 khi dev; ~180–600 nghìn đồng/tháng khi deploy |
| Observability | Prometheus + Grafana (hoặc Grafana Cloud free), Uptime Kuma, Sentry free tier | Đủ dùng | 0 |
| CI | GitHub Actions | Repo đã có `.github/` | 0 |

**Về VPS:** không dùng Oracle Cloud Free (không đăng ký được tài khoản, 11/2026). Từ S1 tới S8 mọi thứ chạy trên laptop; job hằng đêm chạy khi máy mở, `--incremental` tự nạp bù ngày bị lỡ; buổi demo dùng Cloudflare Tunnel để có URL công khai. Chỉ thuê VPS 8 GB từ P8 (deploy): Hetzner CAX21 nếu thanh toán được bằng thẻ/PayPal, nếu không thì VPS Việt Nam trả bằng chuyển khoản. Azure for Students (100 USD/năm, không cần thẻ) chỉ đủ cho máy nhỏ ngắn hạn. Toàn bộ stack là Docker Compose nên di chuyển giữa nhà cung cấp mất < 1 giờ + restore backup từ R2.

**Ngân sách bộ nhớ (máy 8 GB):** Postgres 2 GB · Valkey 256 MB · api 300 MB · worker 250 MB · processor 400 MB · ingestor + archiver 300 MB · Dagster (webserver + daemon + run) ~1,2 GB · backtest 500 MB · Caddy + Prometheus/Grafana 500 MB · còn ~2 GB cho OS và dư phòng. Máy 4 GB không đủ khi có Dagster (ADR-18); laptop dev cần ≥ 16 GB RAM.

---

## 9. Triển khai

```
VPS (Docker Compose)
├── caddy            :443  → api:3000 (REST + /ws)
├── api              Fastify (TS)       ← có thể chạy N replica
├── worker           TS: matcher, risk, notifier, job EOD giao dịch
├── ingestor         Python
├── stream-processor Python             ← stateful, 1 instance/partition
├── batch            Python (Dagster)
├── backtest         Python worker (hàng đợi backtest_runs)
├── postgres         Timescale
├── valkey
└── monitoring       prometheus, grafana, uptime-kuma (tùy chọn)

Cloudflare: DNS + proxy/cache + R2 (bronze, backup)
```

- **CI/CD:** GitHub Actions → lint/type-check/test (cả TS và Python) → build image → push GHCR (free cho public/limited private) → SSH `docker compose pull && up -d`.
- **Secrets:** file `.env` trên VPS (quyền 600) hoặc SOPS + age; không commit.
- **Backup/DR:** `pg_dump` hằng ngày + WAL archive (wal-g) lên R2; giữ 7 bản ngày, 4 bản tuần. Bronze trên R2 đã là bản sao dữ liệu thị trường → có thể dựng lại silver/gold bằng replay. **Diễn tập restore mỗi tháng** (một backup chưa từng restore thử thì chưa phải backup).
- **RPO/RTO mục tiêu:** RPO ≤ 5 phút (WAL), RTO ≤ 1 giờ.

---

## 10. Scale

### 10.1 Ước tính tải

| Đại lượng | Giả định | Giá trị |
|---|---|---|
| Tick vào | cao điểm đầu/cuối phiên | ~ vài trăm – 2.000 msg/s (cần đo thực tế nguồn) |
| Quote ra sau gộp | 1.600 mã × ≤ 1/s | ≤ 1.600 msg/s nội bộ |
| Frame WS / client | gộp 1 frame/s | 1 frame/s/client |
| Client đồng thời giai đoạn 1 | ~200–1.000 | ≤ 1.000 frame/s → một process Node dư sức |
| Alert | 10.000 alert, đánh giá mỗi bar 1m | ~170 lần đánh giá/s → không đáng kể |
| Ghi DB | 1.600 bar/phút + lệnh + alert event | ~30 ghi/s → không đáng kể |
| Đọc lịch sử | phần lớn cache ở Cloudflare | Postgres chủ yếu phục vụ "hôm nay" |

### 10.2 Nút thắt theo thứ tự sẽ gặp

1. **WebSocket gateway** (số kết nối, CPU serialize) → *tách đầu tiên*: chạy N replica `api` sau Caddy, mỗi replica subscribe Redis Pub/Sub. Không cần sticky session vì trạng thái subscribe nằm trên kết nối. Ước lượng: ~5–10k kết nối/replica 1 vCPU khi đã gộp frame.
2. **Postgres đọc** (dashboard, screener) → Cloudflare cache + `Cache-Control` cho dữ liệu bất biến → thêm **read replica** khi cần.
3. **Stream-processor** (đơn luồng Python) → **partition theo mã** (hash(symbol) mod K), K consumer, mỗi consumer giữ state của phần mã của mình. Redis Streams: một stream/partition.
4. **Batch** chạy chậm → đây là chỗ DuckDB trên Parquet thay thế Postgres cho tính toán nặng (backtest, tính lại toàn bộ indicator lịch sử).

### 10.3 Các nấc scale

| Nấc | Quy mô | Kiến trúc | Chi phí/tháng |
|---|---|---|---|
| **S0 – Dev/Demo** | 1–10 người | Laptop + Cloudflare Tunnel, replay mode | 0 |
| **S1 – Launch** | ≤ 1.000 người dùng, ≤ 300 đồng thời | 1 VPS, mọi thứ trong Compose | ~180–600 nghìn đồng (VPS 8 GB) |
| **S2 – Growth** | ≤ 10.000 người dùng, ≤ 3.000 đồng thời | VPS 2 (8 GB) cho Postgres + 2–3 replica API/WS; Dagster | ~30–50 USD |
| **S3 – Scale** | > 10.000 đồng thời | Postgres managed + replica; Redpanda thay Redis Streams; processor partition; cân nhắc ClickHouse cho tick | > 150 USD — lúc này cần mô hình doanh thu |

**Tiêu chí lên nấc (đo, không đoán):** CPU trung bình > 60% trong giờ giao dịch 3 ngày liên tiếp · p95 API > 300 ms · lag consumer group > 5 s · RAM Postgres cache hit < 99%.

---

## 11. Yêu cầu phi chức năng

### Bảo mật
- Mật khẩu Argon2id; session cookie `HttpOnly; Secure; SameSite=Lax`; CSRF token cho request ghi.
- Rate limit Redis token bucket theo IP + user (bài học SSI): đăng nhập 5/phút, đặt lệnh 10/giây, screener 30/phút; trả `429` + `Retry-After`.
- Mọi input validate bằng Zod (TS) / pydantic (Python); DSL screener/alert chỉ cho whitelist.
- Phân quyền: `user`, `admin` (đủ dùng; RBAC đầy đủ là YAGNI ở giai đoạn này).
- Log không chứa email/mật khẩu; tuân thủ tinh thần Nghị định 13/2023 về dữ liệu cá nhân (đồng ý, quyền xóa tài khoản).
- **Tuyên bố miễn trừ:** sản phẩm là công cụ giáo dục/giả lập, không phải khuyến nghị đầu tư, không giao dịch tiền thật.

### Observability
- **Metrics (Prometheus):** số kết nối WS, msg/s vào/ra, lag consumer group, độ trễ tick→client (gắn `ts` nguồn, đo tại gateway), thời lượng job, số dòng mỗi job, email gửi/thất bại.
- **Logs:** JSON có cấu trúc, `trace_id` xuyên API → outbox → notifier.
- **Data observability:** dashboard "sức khỏe dữ liệu" — độ tươi (freshness) mỗi bảng, số gap, số bản ghi bị loại bởi kiểm tra chất lượng. Đây là thứ phân biệt một đồ án DE với một web CRUD.
- **Cảnh báo vận hành** gửi về chính kênh Telegram/email của dev.

### Kiểm thử
- Unit: indicator (golden vectors chung TS/Python), market rules, khớp lệnh, TWR.
- Property-based (Hypothesis / fast-check): ledger luôn cân (Σ cash + giá trị vốn = vốn ban đầu − phí − thuế + lãi/lỗ đã thực hiện).
- Integration: replay một ngày giao dịch thật → assert alert bắn đúng thời điểm, lệnh khớp đúng giá.
- dbt tests cho data quality.
- E2E (Playwright): luồng đăng ký → đặt lệnh → thấy danh mục.

---

## 12. Cấu trúc monorepo đề xuất

Repo hiện tại là pnpm + turbo (TypeScript). Python sống cạnh với `uv` workspace.

```
apps/
  web/                    # React SPA
  api/                    # Fastify REST + WS gateway
  worker/                 # matcher, risk, notifier, job EOD giao dịch
packages/
  eslint-config/          # (đã có)
  contracts/              # JSON Schema / TS types cho message Redis + DSL alert/screener
                          #   + fixtures/indicators/*.json (golden vectors)
  indicators-ts/          # indicator cho client
  trading-core/           # AccountPolicy, luật thị trường, phí/thuế, phiên, metrics (hàm thuần)
  db/                     # Kysely client + type sinh từ DB
  shared/                 # types/validators dùng chung TS
data/                     # uv workspace (Python)
  pyproject.toml
  gemtrade_data/
    adapters/             # ssi, dnse, replay
    ingestor/
    processor/            # bars, indicators (incremental), alerts, matching
    batch/                # jobs / dagster assets
    quality/
  dbt/                    # models: staging (silver) → marts (gold)
  tests/
db/
  migrations/             # dbmate *.sql — nguồn sự thật của schema
infra/
  docker-compose.yml
  Caddyfile
  grafana/
docs/
  architecture.md         # tài liệu này
```

Turbo pipeline gọi được `uv run pytest` qua script trong `package.json` của `data/` để `pnpm test` chạy cả hai ngôn ngữ.

---

## 13. Lộ trình (≈ 20 tuần)

Lộ trình chi tiết theo phase (P0–P8), thứ tự cắt khi thiếu thời gian: `docs/business-spec.md` §14 và `docs/superpowers/plans/2026-11-20-gemtrade-roadmap.md`.

---

## 14. Bản đồ kỹ năng (mục tiêu "học giỏi")

| Data Engineering | Web / Backend |
|---|---|
| Ingest batch + streaming, adapter pattern | REST API design, WebSocket protocol design |
| Medallion architecture, Parquet, partitioning | Auth, session, CSRF, rate limiting |
| Time-series DB, continuous aggregates, compression | Transactional outbox, idempotency key |
| dbt models + tests, data quality, data freshness | Optimistic UI + versioning, đồng bộ đa thiết bị |
| Orchestration (Dagster assets, partition, backfill) | Canvas charting, coalescing/throttling ở client |
| Event-time vs processing-time, late data, Lambda mini | Observability: metrics, structured logs, tracing |
| Incremental computation (EMA/RSI O(1)) | Docker Compose, CI/CD, backup/restore |
| Analytics: TWR, drawdown, Sharpe, beta | Kiểm thử property-based, E2E |

---

## 15. Rủi ro

| Rủi ro | Mức | Giảm thiểu |
|---|---|---|
| Nguồn dữ liệu free đổi API / chặn | Cao | Adapter pattern, ≥ 2 nguồn cho OHLCV, bronze lưu thô, replay mode để không phụ thuộc khi demo |
| Điều khoản dữ liệu không cho phân phối lại | Trung bình | Giữ ở phạm vi học thuật/cá nhân; giới hạn người dùng; ghi rõ nguồn |
| Laptop không chạy 24/7 nên lỡ job hằng đêm | Thấp | Job idempotent, `--incremental` nạp bù; chỉ production (P8) mới cần VPS 24/7 |
| VPS production hỏng / phải đổi nhà cung cấp | Trung bình | Toàn bộ là Docker Compose + backup R2 → dựng lại trên VPS khác < 1 giờ; spike đo RAM cuối P1 |
| Lệch chỉ số giữa TS và Python | Trung bình | Golden test vectors chung |
| Email vào spam / hết quota | Trung bình | SPF/DKIM/DMARC, digest, in-app làm kênh chính |
| Ôm đồm quá nhiều module | Cao | Lộ trình theo lát cắt dọc, mỗi giai đoạn có demo |

---

## 16. Bảng quyết định kiến trúc (ADR tóm tắt)

| ID | Quyết định | Phương án bị loại | Lý do |
|---|---|---|---|
| ADR-01 | Modular monolith + data plane | Microservices | 1 dev, 1 máy; tách khi đo thấy cần |
| ADR-02 | Postgres + Timescale cho cả OLTP và time-series | Postgres + InfluxDB/ClickHouse | Một DB = một backup, một kỹ năng, join được giữa user và giá |
| ADR-03 | Redis Streams + Pub/Sub | Kafka | Quy mô VN nhỏ; bronze Parquet làm log replay |
| ADR-04 | Python cho dữ liệu, TS cho web | Một ngôn ngữ | Hệ sinh thái DE (polars, dbt, dagster) vs hệ sinh thái web; hợp đồng qua schema |
| ADR-05 | Alert đánh giá khi bar đóng | Theo từng tick | Giảm cảnh báo giả, giảm CPU, deterministic khi replay |
| ADR-06 | Ledger bất biến cho paper trading | Cập nhật số dư trực tiếp | Kiểm toán được, sửa lỗi an toàn |
| ADR-07 | Screener là bảng gold tính sẵn | Search engine / OLAP cube | 1.600 dòng — Postgres là đủ |
| ADR-08 | Lightweight Charts | Tự vẽ / ChartJS | Canvas, miễn phí, chuẩn ngành |
| ADR-09 | Transactional outbox cho thông báo | Gửi email trực tiếp trong processor | Không mất / không trùng thông báo khi lỗi |
| ADR-10 | Replay simulator là thành phần hạng nhất | Chỉ dùng dữ liệu live | Dev/test/demo ngoài giờ, load test, test deterministic |
| ADR-11 | DNSE realtime chính, SSI dự phòng, active–standby | Yahoo Finance realtime; chạy song song 2 nguồn | Yahoo không có API chính thức/không phủ VN; 2 nguồn active cùng lúc gây đếm trùng volume |
| ADR-12 | Dữ liệu thị trường = **state** (mất được, bản mới nhất thắng); sự kiện người dùng = **event** (REST là nguồn sự thật, WS chỉ báo) | Một kênh tin cậy cho tất cả | Cho phép gộp/drop frame giá thoải mái mà không bao giờ mất lệnh khớp hay alert |
| ADR-13 | WebSocket JSON gộp 1 frame/giây | SSE, MessagePack ngay từ đầu, đẩy từng tick | Một kết nối 2 chiều cho cả sub/unsub; gộp giảm 10–100× tải; MessagePack khi đo thấy cần |
| ADR-14 | Giá lưu dạng số nguyên + `price_scale` theo mã | float | Không sai số làm tròn; dùng chung cho VND (scale 0), chỉ số (2), HĐTL (1), crypto (8) |
| ADR-15 | Khớp lệnh ở `worker` (TS), luật trong `packages/trading-core` dùng chung API/UI/matcher | Khớp trong processor Python | Luật giao dịch viết một lần; backtest Python chỉ cần tập con, kiểm bằng golden fixtures |
| ADR-16 | LO xét khớp khi nến 1m đóng; lệnh thị trường khớp ngay | Khớp theo quote mỗi giây | Xác định, replay/backtest giống hệt; trễ ≤ 60 giây chấp nhận được với giả lập |
| ADR-17 | Hai loại tài khoản (cơ sở, phái sinh) chung đường ống, khác nhau qua `AccountPolicy` | Hai hệ thống giao dịch riêng | Một sổ cái, một API; thêm loại tài khoản không sửa code cũ |
| ADR-18 | Dagster từ P1 trên máy ≥ 8 GB (laptop khi dev, VPS 8 GB khi deploy) | APScheduler trên 4 GB | DAG cuối ngày nhiều bước, nhiều ngôn ngữ cần quan sát được |
| ADR-19 | Nguồn nến ngày lịch sử: DNSE LightSpeed REST chính, SSI FastConnect Data dự phòng, cùng interface `HistoricalSource` | vnstock (bị gỡ khỏi PyPI); chỉ SSI | SSI bắt đăng ký IP cố định, DNSE thì không; DNSE vốn đã là nguồn realtime nên một tài khoản dùng cho cả hai |
| ADR-20 | Dev/demo trên laptop + Cloudflare Tunnel; production VPS 8 GB (Hetzner CAX21 / VPS Việt Nam) từ P8 | Oracle Cloud Always Free | Không đăng ký được Oracle; laptop đủ cho phát triển, chỉ trả tiền VPS ~2 tháng cuối |
| ADR-25 | Nguồn BCTC (P6.1): API công khai không chính thức của Vietcap (`trading.vietcap.com.vn/api/iq-insight-service/v1/company/{symbol}`), giãn ≥ 10 s/lời gọi theo `Crawl-delay`; tự tính chỉ số (EPS TTM, BVPS, ROE, P/E, P/B) từ BCTC thô, chỉ số của Vietcap chỉ để đối chiếu; số cổ phiếu đối chiếu với `ListedShare` của SSI. Chủ dự án chấp nhận rủi ro điều khoản (2026-12-05). *ADR-21…24 không dùng (số bị bỏ qua); thị trường quốc tế là ADR-30.* | DNSE, SSI (không có BCTC); TCBS (chặn Cloudflare); KBS (hết hoạt động); FiinPro/Vietstock API (trả phí, trái D1); PDF công bố thông tin (trích xuất quá nặng) | Nguồn miễn phí duy nhất trả đủ BCTC năm và quý, đã tách theo loại DN (ngân hàng, bảo hiểm, chứng khoán). Rủi ro: không chính thức, có thể đổi hoặc bị chặn → adapter sau interface riêng, lưu bronze JSON nguyên bản, dữ liệu cũ vẫn dùng được khi nguồn hỏng (`docs/superpowers/notes/p6-financials-sources.md`) |
| ADR-26 | Lớp gold `screener_snapshot` dùng `dbt-core` + `dbt-postgres` trong schema riêng `gold` (`data/dbt/`), chạy trong cùng process qua `dbtRunner` (`screener/dbt_runner.py`), không dùng `dagster-dbt`; dbmate giữ toàn quyền schema `public` (kể cả `latest_prices`). `gold.screener_snapshot_history` là bảng incremental thường với `unique_key = ['as_of', 'symbol']` (`delete+insert`) thay vì partition/hypertable theo ngày | SQL tay trong job Python; `dagster-dbt`; TimescaleDB hypertable hoặc partition theo ngày cho history | Tách rạch ròi quyền sở hữu schema (`public` vs `gold`) nên Kysely codegen không đổi và dbmate không xung đột dbt; `dbtRunner` tránh phụ thuộc thêm gói `dagster-dbt`; ~400 nghìn dòng/năm của bảng history đủ nhỏ để bảng thường không cần overhead partition |
| ADR-27 | Backtest (`P7.2`) đọc nến ngày tầng gold từ Parquet (`GOLD_URI`) qua DuckDB (`backtest/data.py`), không truy vấn `ohlcv_1d` trực tiếp trên Postgres; **không cộng thêm cổ tức tiền mặt** vì `ohlcv_1d` là giá đã điều chỉnh theo DNSE (đóng câu hỏi mở BR-102); việc phân giải vũ trụ (`symbol`/`watchlist`/`screen`, lọc `stock`/`etf` theo BR-107, cắt 100 mã theo vốn hoá, gắn `survivorship_bias` nếu thiếu history) thực hiện ở API TS lúc xếp hàng và lưu vào `backtest_runs.resolved_symbols` | Đọc `ohlcv_1d` trực tiếp từ Postgres; cộng thêm cổ tức tiền lên giá đã điều chỉnh (gây đếm trùng); dịch DSL screener lần hai bên Python | DuckDB đọc Parquet phân vùng theo năm nhanh (100 mã × 2.500 phiên < 1 s) và tách tải phân tích khỏi OLTP Postgres; không cộng cổ tức trùng trên giá điều chỉnh; giữ DSL screener một nguồn sự thật duy nhất ở `@gemtrade/screener` |
| ADR-28 | Công cụ vẽ trên biểu đồ (F-20, S13) dùng `lightweight-charts-drawing@0.11.1` (MIT, không phụ thuộc runtime, peer Lightweight Charts v5), **pin đúng phiên bản** và chỉ được gọi qua lớp `DrawingLayer` (`apps/web/src/chart/drawing-layer.ts`, cài đặt `lcd-drawing-layer.ts`); dữ liệu lưu theo hợp đồng riêng (`drawingSchema`: UUID, thời gian ISO, giá thật) qua `drawing-codec.ts`, không lưu JSON của thư viện | Tự viết công cụ vẽ trên canvas của Lightweight Charts; plugin primitive mẫu của TradingView; thư viện vẽ khác kèm biểu đồ riêng | Đủ 7 công cụ cần cho BR-110 mà không đổi thư viện biểu đồ. Rủi ro: bản 0.x, một người duy trì, API có thể đổi; bù lại bằng pin, lớp `DrawingLayer` (test web chạy với `fake-drawing-layer.ts`) và codec nên có thể thay hoặc tự port mà không đổi dữ liệu đã lưu. Bundle chính tăng ~73 kB gzip (439 → 512 kB) |
| ADR-29 | Blog (F-30, S14): ảnh tải lên lưu bytes trong bảng Postgres `blog_images` (≤ 2 MiB, JPEG/PNG/WebP, magic bytes khớp `Content-Type`) và phục vụ qua `GET /api/v1/blog/images/:id` với `Cache-Control: immutable`; bài lên lịch được coi là đã đăng **lúc đọc** (`status = 'scheduled' AND publish_at <= now()`, một bộ lọc `publishedFilter` dùng cho mọi đường công khai và SEO), không có job đăng bài. Markdown render bằng `marked` 18.3.0 và lọc bằng `sanitize-html` 2.18.2 (allow-list, ảnh chỉ từ `/api/v1/blog/images/`) trong một hàm dùng chung cho preview, API và trang SEO (R4, R5, R9) | Lưu ảnh lên R2/S3 hoặc ổ đĩa; job Dagster/worker chuyển trạng thái khi tới giờ; render Markdown phía trình duyệt | Không thêm hạ tầng lưu trữ hay tiến trình trước khi deploy (S18); bản sao lưu Postgres đã gồm cả ảnh; bài tới giờ là hiện ngay, không lệ thuộc lịch chạy job, và không có trạng thái "đã đăng" để lệch với `publish_at`. Rủi ro: DB lớn dần theo ảnh (giới hạn 2 MiB/ảnh, blog do admin viết nên ít); danh sách công khai cache 60 s nên khách thấy bài mới chậm tối đa 60 s |
| ADR-30 | Thị trường quốc tế trong cùng các mặt phẳng (`ingest-us`, luồng nến trễ, ví theo đồng tiền; F-31, S15): một tiến trình mới `ingest-us` (Compose `us-ingestor`, profile `realtime`) giữ luồng Alpaca IEX cho 30 mã, poll nến SIP 15 phút (Alpaca REST) cho phần còn lại và tỷ giá Yahoo, ghi thẳng `ohlcv_1m` / `md:bars:1m` (mã realtime) hoặc `ohlcv_15m_delayed` / `md:bars:15m` (mã trễ), `quote:{sym}`, `fresh:{sym}` và `market:us:status`, **không đi qua `md:ticks` hay processor DNSE**. Ví đa tiền tệ dùng chính sổ cái hiện có: đơn vị `cash.*` theo đồng tiền (trigger theo loại tài khoản thay CHECK `VND`), chiếu vào bảng `wallet_balances`, đổi tiền là lệnh `fx_orders` khớp ở lần cập nhật tỷ giá kế tiếp qua vòng lặp worker; `AccountPolicy` thêm `international` (`internationalPolicy`), khớp lệnh Mỹ là hàm thuần ở `trading-core` (nến phải bắt đầu sau lúc đặt, hệ số bù IEX). Mọi job và truy vấn VN lọc `market = 'vn'` và có test riêng cho từng job. Độ tươi (`realtime`/`delayed`/`lost`) và chế độ suy giảm sau 30 phút mất nguồn là trạng thái Valkey, đọc qua REST | Một dịch vụ quốc tế tách hẳn (DB và API riêng); đưa mã Mỹ qua `md:ticks` và processor DNSE; tự thêm cột tiền vào `cash_balances`; Yahoo cho cả giá trễ Mỹ | Bộ ingestor và processor VN giữ nguyên nên thông lượng VN không giảm (đo +0,07 %); nến Alpaca đã dựng sẵn nên không cần gộp tick; sổ cái, API lệnh và biểu đồ dùng lại. Rủi ro: thêm một tiến trình phải chạy; ánh xạ trường luồng IEX, độ trễ SIP thật và hệ số IEX chưa kiểm trực tiếp; không có nguồn dự phòng nến trễ (Alpaca chặn thì Mỹ ngừng nhận lệnh theo BR-176); nguồn dữ liệu cần điều khoản dùng riêng (§18.11 business-spec) |

---

## 17. Câu hỏi mở cần thảo luận

1. ~~**Nguồn realtime**~~ — **đã chốt**: DNSE chính, SSI dự phòng, Yahoo chỉ cho benchmark quốc tế (§5.1, §5.7, ADR-11).
2. ~~**Frontend**~~ — **đã chốt**: Vite SPA (technical-design §5).
3. ~~**Phạm vi người dùng**~~ — **đã chốt**: đồ án + người dùng thử (business-spec D1). Câu hỏi gốc: chỉ demo đồ án (S0–S1), hay hướng tới người dùng thật (S2)? Ảnh hưởng tới điều khoản dữ liệu và yêu cầu bảo mật.
4. ~~**Mức độ khớp lệnh**~~ — **đã chốt**: theo giá khớp thật, nến 1m (D2, ADR-16). Câu hỏi gốc: chỉ khớp theo giá khớp (đơn giản), hay mô phỏng sổ lệnh/bước giá theo dư mua-bán (cần dữ liệu độ sâu thị trường)?
5. ~~**Orchestrator**~~ — **đã chốt**: Dagster từ P1 (ADR-18). Câu hỏi gốc: chấp nhận Dagster ngay từ P1 (học được nhiều hơn, tốn RAM hơn) hay APScheduler trước?
6. ~~**Phạm vi chỉ số**~~ — **đã chốt**: 8 chỉ báo (D4). Câu hỏi gốc: chỉ 4 chỉ số bắt buộc (SMA, EMA, RSI, MACD) hay mở rộng Bollinger/Stochastic/ATR ngay?
7. ~~**Backtest**~~ — **đã chốt**: trong phạm vi, P7 (D4). Câu hỏi gốc: có nằm trong phạm vi không? (Hạ tầng DuckDB + Parquet + replay đã gần như sẵn sàng cho nó — chi phí biên thấp, giá trị trình bày cao.)
