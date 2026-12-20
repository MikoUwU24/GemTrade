# GemTrade — Kế hoạch sprint

> **Trạng thái:** v0.1 · 2026-11-21 · chia lộ trình ≈ 20 tuần (P0–P8) thành 10 sprint 2 tuần + 1 tuần đệm Tết.
> **Đầu vào:** `docs/business-spec.md` (§14 lộ trình, thứ tự cắt), `docs/technical-design.md` (lựa chọn kỹ thuật, §9 spike), `docs/architecture.md`.
> **Plan chi tiết TDD** của từng phase được viết ngay trước khi phase bắt đầu, lưu local ở `docs/superpowers/plans/` (không commit, theo quy ước repo), rồi gộp vào `docs/superpowers/archive/` khi ship.

## Quy ước

- **Độ dài sprint:** 2 tuần, thứ Hai → Chủ nhật tuần sau. Một người làm chính.
- **Đầu sprint (thứ Hai):** chọn backlog từ bảng dưới, viết hoặc cập nhật plan chi tiết của phase.
- **Cuối sprint (thứ Sáu tuần 2):** demo trên **replay** (không phụ thuộc giờ giao dịch thật); ghi retro 3 dòng (tốt / chưa tốt / thay đổi) vào cuối file này.
- **Definition of Done của một hạng mục:** test xanh (unit + tích hợp với Postgres thật) · CI xanh · chạy được trên replay · archive cập nhật trước khi push (`archive-before-push`).
- **Nhánh:** mỗi phase một nhánh `feat/pN-<tên>`, merge vào `main` khi demo phase đạt.
- **Khi trễ:** cắt theo thứ tự F-31 quốc tế (P9.3 → P9.2 → toàn bộ) → F-18 thi đấu → F-26 lệnh điều kiện → F-13 Web Push → F-10 phái sinh → F-17 backtest (business-spec §14). F-23, F-25 tự bỏ nếu spike nguồn không đạt. Không cắt test, data quality, chức năng M.
- **Kiểm "giống production" mỗi sprint (từ S11, cho tới khi deploy ở S18):** chạy `docker compose` đủ các profile với giới hạn tổng 8 GB RAM, và chạy E2E sau một reverse proxy cục bộ (`TRUST_PROXY`, `CF-Connecting-IP`). Ghi kết quả vào retro.
- **Mã hạng mục:** `P1.3` = task 3 của phase P1 (danh sách task theo roadmap, tóm tắt ở cột Backlog).

## Lịch tổng

| Sprint | Ngày | Phase | Mục tiêu sprint |
|---|---|---|---|
| S1 | 23/11 – 06/12/2026 | P0 | Dữ liệu nến ngày sạch trong Postgres, chạy lại an toàn |
| S2 | 07/12 – 20/12 | P1 | Chỉ báo đúng ở cả hai ngôn ngữ, API lịch sử |
| S3 | 21/12/2026 – 03/01/2027 | P1 → P2 | Biểu đồ trên web, Dagster; mở đầu realtime |
| S4 | 04/01 – 17/01 | P2 | Bảng giá realtime, tài khoản, watchlist |
| S5 | 18/01 – 31/01 | P3 | Đặt lệnh, sổ cái, khớp lệnh cơ sở |
| S6 | 01/02 – 21/02 (3 tuần, gồm Tết) | P3 → P4 | Hoàn tất giao dịch cơ sở; bắt đầu phái sinh |
| S7 | 22/02 – 07/03 | P4 → P5 | Phái sinh xong; cảnh báo |
| S8 | 08/03 – 21/03 | P5 → P6 | 4 kênh thông báo; screener |
| S9 | 22/03 – 04/04 | P6 → P7 | Dashboard hiệu suất; backtest |
| S10 | 05/04 – 18/04 | P7 → P8 | Thi đấu; rate limit, metrics, backup (P8.1, P8.3, P8.5). Triển khai dời sang S18 |
| S11 | 19/04 – 02/05 | P5 bổ sung | Lệnh điều kiện, lịch sự kiện, PWA (F-26, F-24, F-28) |
| S12 | 03/05 – 16/05 | P6 bổ sung | Trang chủ, tổng quan thị trường, tin tức VN (F-22, F-29) |
| S13 | 17/05 – 30/05 | P6 bổ sung | Biểu đồ nâng cao, lệnh và sự kiện trên biểu đồ, nhật ký giao dịch (F-21, F-20, F-27) |
| S14 | 31/05 – 13/06 | P7–P8 bổ sung | Blog; spike rồi khối ngoại, phân tích cơ bản; phần còn lại của F-28 (F-30, F-23, F-25, F-28) |
| S15 | 14/06 – 27/06 | P9 | Spike nguồn quốc tế; cổ phiếu Mỹ (IEX realtime 30 mã, SIP trễ 15 phút), tài khoản quốc tế 4 ví, đổi tiền, chia tách/cổ tức Mỹ, NAV USD so với S&P 500 (F-31: P9.0, P9.1); đã merge qua PR #41, kiểm live nguồn Mỹ còn chờ |
| S16 | 28/06 – 11/07 | P9 | XETRA, LSE, Euronext Paris, TSE (F-31: P9.2): nến Yahoo 15 phút trễ (`ingest-intl`), giờ nghỉ trưa TSE, lô 100 và biên độ TSE (BR-186), thuế tem LSE và FTT Paris, T+2 theo lịch từng sàn, chia tách/cổ tức và NAV USD; xây trên `feat/s16` (2026-12-19), chưa push; bảng JPX, danh sách FTT, rổ và nguồn Yahoo live chờ chủ dự án kiểm |
| S17 | 12/07 – 25/07 | P9 | Trang thị trường từng sàn (VN · Mỹ · EU · Nhật), trang tổng quan mã, điểm tin quốc tế (F-22, F-31, BR-161, BR-163, BR-200…206); P9.3 vào phần đệm |
| S18 | 26/07 – 08/08 | P8 | Load test, VPS, deploy, CI/CD, tài liệu as-built, báo cáo đồ án (P8.2, P8.4, P8.6) |

Tết Nguyên đán 2027 rơi vào khoảng 06/02 → S6 kéo dài 3 tuần với khối lượng của 2 tuần.

S11–S17 (thêm 2026-12-06) chứa F-20…F-31 (business-spec §17, §18). Thứ tự trong từng sprint theo business-spec §17.12. Đến 2026-12-06 tiến độ thực tế đã tới S8–S9, nên ngày của các sprint chỉ là mốc danh nghĩa: sprint sau bắt đầu ngay khi sprint trước đạt demo. F-24, F-26 và PWA thuộc P5 theo spec, nhưng P5 đã ship nên được xếp vào S11 thay vì chen vào S7–S8.

Ngày 2026-12-08 quyết định dời P8.2, P8.4 và P8.6 từ S10 sang S18, sau khi đủ tính năng. Lý do: chỉ deploy và load test một lần trên hệ thống cuối cùng, vì P9 đổi tải và cấu hình, và báo cáo đồ án viết khi đã hết tính năng. Cái giá: đến hết S17 hệ thống chỉ chạy local, nên mỗi sprint phải qua bài kiểm "giống production" ở phần Quy ước.

---

## S1 — Nền móng dữ liệu (P0)

**Mục tiêu:** `gemtrade-data ingest-daily` nạp nến ngày cổ phiếu, ETF, chỉ số toàn thị trường; chạy lại không trùng.

| Backlog | Liên kết |
|---|---|
| P0.1–0.2 Docker Compose (Timescale, Valkey, dbmate) + migration `instruments`, `cw_details`, `future_details`, `trading_calendar`, `job_runs`, `ohlcv_1d` | technical-design §6 |
| P0.3 Workspace Python `data/` (uv, ruff, mypy, pytest) trong turbo | TD-13 |
| P0.4 Kiểm tra chất lượng nến ngày | architecture §5.4 |
| P0.5 Adapter SSI FastConnect Data (vnstock đã bị gỡ khỏi PyPI) | technical-design §9 #1 |
| P0.5b Adapter **DNSE LightSpeed REST** làm nguồn mặc định (không cần IP cố định) + spike CW/HĐTL | ADR-19 |
| P0.6–0.7 Bronze writer, repository, `job_runs` | |
| P0.8 CLI `seed-instruments`, `build-calendar`, `ingest-daily` | BR-20 |
| P0.9 CI cho Python | |
| Việc song song: **mở tài khoản DNSE, lấy API key LightSpeed** (SSI tùy chọn) | rủi ro lịch trình |

**Demo:** nạp từ 2024 (> 500k dòng), chạy lại không đổi số dòng, giá FPT khớp bảng giá công khai; backfill 2015 chạy qua đêm.

## S2 — Chỉ báo & API lịch sử (P1 phần 1)

**Mục tiêu:** 8 chỉ báo cho cùng kết quả ở TS và Python; API trả nến.

| Backlog | Liên kết |
|---|---|
| P1.1 `packages/contracts` (Zod → JSON Schema → pydantic, `contracts:check`) ✅ 23/11/2026 | TD-01 |
| P1.2 Golden vectors 8 chỉ báo ✅ 23/11/2026 | BR-24, BR-25 |
| P1.3 `packages/indicators-ts` ✅ 23/11/2026 | F-05, F-06 |
| P1.4 Indicator Python (batch + tăng dần) ✅ 23/11/2026 | |
| P1.5 Theo dõi giá điều chỉnh DNSE (`refresh-daily`, `ohlcv_1d_raw`, `adjustment_events`) ✅ 23/11/2026 | BR-21 |
| P1.7 `packages/db` (Kysely) + `apps/api`: `/bars`, `/instruments`, OpenAPI ✅ 23/11/2026 | TD-02, TD-09 |

**Demo:** `curl /api/v1/bars?symbol=FPT&tf=1D`; test golden xanh ở cả hai ngôn ngữ.

## S3 — Biểu đồ, Dagster, mở đầu realtime (P1 phần 2 → P2)

**Mục tiêu:** người dùng xem biểu đồ có chỉ báo trên web; DAG ngày chạy trong Dagster; có replay.

| Backlog | Liên kết |
|---|---|
| P1.6 Dagster: asset hóa job P0 + chỉ báo + sự kiện quyền + data quality — **xong 2026-11-23** (`nightly_eod` 16:00 T2–T6, 3 asset check; không có asset sự kiện quyền riêng vì giá đã điều chỉnh từ nguồn, `refresh-daily` lo phần điều chỉnh lại) | TD-11 |
| P1.8 `apps/web`: tìm mã, Lightweight Charts, 1D/1W/1M, 8 chỉ báo — **xong 2026-11-23** (E2E Playwright: RSI legend = `indicators_daily.rsi14`) | F-03, F-04 |
| P1.9 Spike RAM trên máy đích — **xong một phần 2026-11-23** (Postgres + Valkey + Dagster + api; chưa có replay ×10, phần còn lại ở P2.11) | §9 #3, `docs/superpowers/notes/p1-ram-spike.md` |
| P2.0 **Spike DNSE** (tick/giây, HĐTL, CW, sự kiện phiên) — **xong một phần 2026-11-24** (giao thức, xác thực, giới hạn đã kiểm chứng; hôm đó không có phiên nên field tick/phiên chỉ suy từ REST lịch sử; **chạy lại live ở phiên giao dịch kế tiếp**, notes `docs/superpowers/notes/p2-dnse-stream.md`) | §9 #2 |
| P2.1 Contracts `Tick`, `Bar`, `SessionEvent`, frame WS — **xong 2026-11-23** | architecture §5.7 |
| P2.2 Replay + Binance, `MarketClock` — **xong 2026-11-23** (`md live\|record\|replay`, replay ×1/×10/×60 vào `md:ticks`; P2.0 spike DNSE chưa làm) | TD-04 |

**Demo:** mở FPT bật Bollinger + RSI; Dagster UI hiển thị DAG; replay phát tick vào `md:ticks`.

## S4 — Realtime, tài khoản, watchlist (P2)

**Mục tiêu:** bảng giá cập nhật trực tiếp; người dùng đăng ký, có watchlist đồng bộ.

| Backlog | Liên kết |
|---|---|
| P2.3 `ingestor` DNSE + SSI, failover; `archiver` — **xong 2026-11-24** (standby `rest_poll`, SSI để P8; failover 30,4 s; ingestor ~40k tick/s; mapping DNSE chưa kiểm chứng live) | ADR-11 |
| P2.4 `processor`: tick → bar 1m, `quote:*`, `latest_prices`, `md:bars:1m` — **xong 2026-11-24** (thêm `sys:state`, `reference_prices` + `seed-reference`) | |
| P2.5 `ohlcv_1m` + continuous aggregates; chuỗi `VN30F1M` — **xong 2026-11-24** (`ohlcv_5m/15m/1h`, view `continuous_futures`) | BR-22 |
| P2.6 WS gateway — **xong 2026-11-27** (`/ws?v=1`, gộp 1 frame/s, shared Valkey subscriber + ref-count, cap 200 kênh / 5 kết nối, backpressure `4008`, 60 s idle, kiểm `Origin`) | ADR-12, ADR-13 |
| P2.7 Auth (đăng ký, xác thực email, đăng nhập, khóa, xóa) — **xong 2026-11-24** (Argon2id, cookie `gt_session`, Mailpit cho dev; purge chưa lên lịch, để P8) | F-01, BR-01…07 |
| P2.8 Watchlist có `version` — **xong 2026-11-27** (`If-Match`/412, chuông `user:{id}` + refetch đa tab ≤ 2 s qua `/ws`) | F-07, BR-10…12 |
| P2.9 Bảng giá ảo hóa, nến 1m live, trang CW/HĐTL — **xong 2026-11-27** (`/board` ảo hóa + subscribe cửa sổ ±20, nến 1m live + gap-fill, `InstrumentInfo` CW/HĐTL) | F-02 |
| P2.10 Danh mục CW/HĐTL — **xong 2026-11-24** (477 CW, 4 HĐTL VN30, nhóm VN30; `cw_details` nhập tay qua CSV) | business-spec §15 |
| P2.11 Đo lại RAM với replay ×10 + processor/worker/ingestor/archiver (technical-design §9 #3) — **xong 2026-11-27** (~2,4 GiB trong phiên, ~3,4 GiB đỉnh trùng EOD, 58,7–60,0 FPS bảng giá 400 dòng) | `docs/superpowers/notes/p2-ram-remeasure.md` |

**Demo:** replay ×10, hai tab cùng giá; tắt nguồn chính → failover < 45 s; đăng ký → watchlist đồng bộ hai tab.

**Tiêu chí nghiệm thu (AT-S4-xx)** — trạng thái cập nhật 2026-11-28 (nhánh `feat/p2-s4`). Các ✅ của P2d (AT-S4-05, 06, 08, 09) dựa trên test đã viết lại sau review P2d; toàn bộ bộ test chạy xanh tại `8b569a5`. ✅ đạt · 🟡 một phần · ⬜ chưa.

| ID | Liên kết | Given / When / Then | Trạng thái | Test / bằng chứng |
|---|---|---|---|---|
| AT-S4-01 | F-01, BR-01, BR-02 | **Given** khách chưa có tài khoản. **When** đăng ký, mở link trong email (Mailpit), đăng nhập. **Then** vào được; trước khi xác thực chỉ có quyền Khách (403 `EMAIL_NOT_VERIFIED` ở route cần xác thực). Mở lại link đã dùng → 410 `TOKEN_USED` ("đã sử dụng"); link quá 24 giờ → 410 `TOKEN_EXPIRED`. | ✅ | `apps/api/src/auth/routes.db.test.ts`, `apps/web/e2e/account.spec.ts` (local), `apps/web/src/pages/auth/auth-pages.test.tsx` |
| AT-S4-02 | F-01, BR-03 | **Given** tài khoản có mật khẩu đúng. **When** đăng nhập sai 5 lần/15 phút từ cùng email + IP. **Then** lần kế tiếp (kể cả mật khẩu đúng) trả 429 `LOGIN_LOCKED`; IP khác không bị khóa; hết 15 phút tự mở. | ✅ | `apps/api/src/auth/routes.db.test.ts` (10 lần đoán đồng thời chỉ 5 lần chạm kiểm mật khẩu) |
| AT-S4-03 | F-07, BR-10 | **Given** người dùng đã xác thực có 10 watchlist. **When** tạo watchlist thứ 11, hoặc thêm mã thứ 101. **Then** 422 `WATCHLIST_LIMIT` / 400; giới hạn 10 vẫn đúng khi gửi đồng thời. | ✅ | `apps/api/src/watchlist/routes.db.test.ts` |
| AT-S4-04 | F-07, BR-11 | **Given** hai tab cùng mở một watchlist ở version N. **When** tab A lưu (N→N+1), rồi tab B lưu với `If-Match: N`. **Then** tab B nhận 412 `WATCHLIST_VERSION_CONFLICT` kèm `currentVersion`, UI tải lại và báo "Danh sách đã được thay đổi ở nơi khác". | ✅ | `apps/api/src/watchlist/routes.db.test.ts`, `apps/web/src/watchlist/WatchlistPanel.test.tsx` |
| AT-S4-05 | F-07, BR-11 | **Given** hai tab đang mở, cùng người dùng. **When** tab A đổi watchlist. **Then** tab B hiển thị thay đổi trong ≤ 2 giây (nhận `watchlist_changed` qua WS rồi refetch). | ✅ | `apps/api/src/ws/gateway.db.test.ts`, `apps/web/src/realtime/ws-client.test.tsx`, `apps/web/e2e/realtime.spec.ts` |
| AT-S4-06 | F-02, ADR-10 | **Given** replay một ngày thật ×10 vào `md:ticks`. **When** mở hai tab bảng giá. **Then** hai tab hiển thị cùng giá cho cùng mã tại mọi thời điểm (sai khác ≤ 1 frame). | ✅ | `apps/api/src/ws/gateway.db.test.ts`, `apps/web/e2e/realtime.spec.ts` |
| AT-S4-07 | F-02, ADR-11 | **Given** ingestor chạy với nguồn chính + standby trong phiên. **When** nguồn chính im lặng (hoặc cắt mạng). **Then** chuyển sang standby và phát `source_switch` trong < 45 giây; về lại nguồn chính sau ≥ 120 giây khỏe. | ✅ | `data/tests/test_failover.py` (ngưỡng 30 s); đo tay: 30,4 s (`RP`, mục Numbers). Chưa đo với DNSE live |
| AT-S4-08 | F-02 | **Given** bảng giá ở phiên có dữ liệu. **When** xem một mã tăng, giảm, trần, sàn, tham chiếu và bấm bộ lọc HOSE/HNX/UPCoM/VN30/phái sinh/CW/watchlist. **Then** màu tím = trần, xanh lam = sàn, vàng = tham chiếu, xanh lá = tăng, đỏ = giảm; danh sách đúng bộ lọc; hiện trạng thái phiên. | ✅ | `apps/web/src/pages/board/price-color.test.ts`, `apps/web/src/pages/board/board-filters.test.ts`, `apps/web/src/pages/board/BoardTable.test.tsx`, `apps/api/src/market/routes.db.test.ts` |
| AT-S4-09 | F-02, F-03, BR-23 | **Given** đang trong phiên, mở trang mã. **When** có tick mới. **Then** nến 1m cuối trên biểu đồ cập nhật trực tiếp; nến đóng được ghi `ohlcv_1m`. | ✅ | `data/tests/test_bar_builder.py`, `data/tests/test_processor.py`, `apps/web/src/pages/symbol/use-live-candles.test.ts`, `apps/web/e2e/realtime.spec.ts` |
| AT-S4-10 | F-02 | **Given** replay hoặc phiên thật. **When** đo độ trễ từ lúc tick vào `md:ticks` (id entry = giờ tường của Valkey; `ts` gốc vô nghĩa khi replay) tới lúc trình duyệt nhận dòng `q` đầu tiên đã chứa tick đó. **Then** độ trễ p95 ≤ 1,5 giây (gồm ≤ 1 giây gộp). | ✅ | Đo 2026-11-28 (`docs/superpowers/notes/p2-latency.md`, `apps/web/e2e/latency-probe.mjs`), replay ngày VN ×1, 16 phút, 20 tab: lần 1 (processor gộp 1 s) p95 1,84 s chưa đạt; sau khi processor phát ≤ 1 lần/250 ms/kênh (`PUBLISH_INTERVAL_MS`, gateway giữ 1 Hz): 17.218 mẫu, p50 0,76 s, **p95 1,24 s**, p99 1,55 s, max 2,25 s. Chưa đo với DNSE live |
| AT-S4-11 | technical-design §9 #3, #4 | **Given** Compose chạy Postgres, Valkey, Dagster, api + ingestor, processor, archiver, replay ×10. **When** đo RAM sau 30 phút. **Then** tổng nằm trong ngân sách architecture §8–§9 (laptop ≥ 16 GB; VPS 8 GB) và ghi vào `docs/superpowers/notes/p1-ram-spike.md`. | ✅ | Đo lại 2026-11-28 (`docs/superpowers/notes/p2-ram-remeasure.md`): replay ngày VN thật 2026-11-23 (bản ghi DNSE REST, 10 cổ phiếu + 2 CW HOSE) ×10 trong 32 phút, 20 tab khách `/board?group=HOSE` với `TRUST_PROXY=127.0.0.1` + `CF-Connecting-IP` riêng → 20/20 socket mở, không đóng 1008. Tổng đỉnh server 2.482 MiB (~2,4 GiB), trong ngân sách VPS 8 GB; riêng `ingestor + archiver` 536 MiB vượt dòng 300 MiB (ingestor replay nạp cả file). Gateway ≤ 1 frame/s/socket; bảng 434 dòng giữ 60 FPS (p95 16,7 ms) cả khi đứng yên lẫn khi cuộn. Mật độ nháy toàn thị trường chưa đo |

## S5 — Giao dịch cơ sở phần lõi (P3 phần 1)

**Mục tiêu:** đặt lệnh, phong tỏa, khớp LO/MP theo nến 1m với sổ cái cân.

| Backlog | Liên kết | Trạng thái |
|---|---|---|
| P3.1 `market_rule_sets` + seed + golden rules | TD-05 | ✅ |
| P3.2 `packages/trading-core` + `BasePolicy` | ADR-15, ADR-17 | ✅ |
| P3.3 Migration giao dịch + sổ cái kép + trigger cân | technical-design §4.4 | ✅ |
| P3.4 API đặt/hủy lệnh, khóa tài khoản | BR-33…39, TD-06 | ✅ |
| P3.5 `apps/worker` matcher | BR-40…45, ADR-16 | ✅ |
| P3.6a Thanh toán chứng khoán T+2 (`sec.pending` → `sec.available`) — chuyển từ P3.6 sang S5 | BR-46, §6.4 | ✅ |
| P2.0b (mang sang từ S4) Kiểm chứng DNSE live trong một ngày giao dịch: `seed-reference` trước 9h, ingestor live đến sau ATC, đối chiếu field giá/khối lượng/bên mua-bán/pha phiên; đo lại FPS `/board` với toàn thị trường | F-02, BR-23, `realtime-pipeline.md` | 🟡 phiên live 30/11/2026: ingestor DNSE 444 mã từ 08:47 tới sau ATC, 0 source switch, tick loss 0,0058%, FPS 60; còn thiếu đo độ trễ tới trình duyệt và `seed-reference` theo lịch 06:00 (chạy tay, `partial` do DNSE 429) |

**Demo:** replay một ngày: LO mua FPT khớp đúng nến chạm giá, phí đúng; property test sổ cái xanh.

| ID | Liên kết | Given / When / Then | Trạng thái | Test / bằng chứng |
|---|---|---|---|---|
| AT-S5-01 | P3.1, TD-05 | **Given** DB vừa migrate. **When** đọc `market_rule_sets` cho ngày bất kỳ. **Then** có đủ HOSE/HNX/UPCOM/CW/FEES/MATCHING khớp `seed.json`; bản ghi có `effective_from` tương lai không ảnh hưởng hôm nay. | ✅ | `packages/db/src/market-rules.db.test.ts`, `packages/trading-core/src/rule-set.test.ts` |
| AT-S5-02 | BR-36, §6.4 | **Given** golden fixtures bước giá, biên độ, phí, T+2. **When** chạy test trading-core. **Then** mọi case khớp (vd. ref 44.900 HOSE → trần 48.000, sàn 41.800; phí 6.500.000 → 9.750). | ✅ | `packages/trading-core/src/rules.golden.test.ts` |
| AT-S5-03 | BR-30, BR-37, BR-39 | **Given** người dùng đã xác thực. **When** `GET /accounts` rồi đặt LO mua 100 FPT giá 44.500 hai lần cùng `clientOrderId` và cùng nội dung, rồi lần ba cùng `clientOrderId` nhưng khối lượng 200 (kể cả gửi đồng thời). **Then** tài khoản 1 tỷ; lần 1 → 201, phong tỏa 4.456.675; lần 2 → 200 cùng lệnh, không phong tỏa thêm; lần 3 → 409 `ORDER_IDEMPOTENCY_KEY_REUSED`, không ghi gì; luôn chỉ một lệnh. | ✅ | `apps/api/src/trading/routes.db.test.ts` |
| AT-S5-04 | BR-34, BR-35, BR-36, BR-46 | **Given** phiên `CLOSED`/`BREAK`, hoặc giá lệch bước/ngoài biên, lô lẻ, bán quá khả dụng, ATC trong phiên liên tục. **When** đặt lệnh. **Then** 422 với đúng mã (`ORDER_SESSION_CLOSED`, `ORDER_PRICE_TICK_INVALID`, `ORDER_PRICE_OUT_OF_BAND`, `ORDER_QUANTITY_LOT_INVALID`, `ORDER_POSITION_INSUFFICIENT`, `ORDER_TYPE_PHASE_MISMATCH`), không ghi gì. | ✅ | `apps/api/src/trading/routes.db.test.ts` |
| AT-S5-05 | BR-40, BR-43, demo S5 | **Given** replay ngày 2026-11-23, LO mua 100 FPT giá 44.500. **When** nến 1m đầu tiên sau phút đặt lệnh có `low ≤ 44.500`. **Then** khớp đúng nến đó tại 44.500, phí 6.675, tiền khả dụng 995.543.325, phong tỏa 0, `sec.pending` 100 (T+2). | ✅ | `apps/worker/src/replay-day.db.test.ts`, demo replay 2026-11-23 (khớp `02:28:00Z`); RSS worker đo lại 2026-11-28: đỉnh `ps` 90.640 KB, footprint 57–59 MB (xem archive `trading-core.md` Ruling 17) |
| AT-S5-12 | BR-46, §6.4 T+2, demo S5 | **Given** đã mua 100 FPT ngày D = 2026-11-23. **When** ngày D+1 đặt bán 100; ngày D+2 (2026-11-25) sau khi thanh toán chạy (khởi động worker hoặc đổi ngày giao dịch, kể cả đồng hồ replay) đặt LO bán 100 giá 46.000 và có nến chạm giá. **Then** D+1 → 422 `ORDER_POSITION_INSUFFICIENT`; D+2 → chứng khoán khả dụng 100, lệnh khớp 46.000, phí 6.900, thuế bán 4.600, tiền khả dụng 1.000.131.825; chạy lại thanh toán cùng ngày không sinh bút toán mới. | ✅ | `packages/trading-core/src/rules.golden.test.ts` (`settlement-due`), `packages/trading-store/src/settlement.db.test.ts`, `apps/worker/src/settlement.db.test.ts`, `apps/worker/src/replay-day.db.test.ts`, `apps/api/src/trading/routes.db.test.ts` |
| AT-S5-06 | BR-43, BR-44 | **Given** LO 1.000 cp. **When** nến chạm giá có khối lượng 5.000, rồi nến sau chạm giá khối lượng 20.000; hoặc nến khối lượng 0. **Then** khớp 500 rồi 500; nến không khối lượng không khớp. | ✅ | `packages/trading-core/src/matching.golden.test.ts`, `apps/worker/src/matcher/matcher.db.test.ts` |
| AT-S5-07 | BR-41 | **Given** phiên liên tục, quote 45.000. **When** đặt MKT mua 1.000. **Then** khớp ngay ≤ 10% khối lượng nến gần nhất tại 45.045 (+0,1%, không vượt trần), phần còn lại khớp ở các nến sau. | ✅ | `apps/worker/src/matcher/matcher.db.test.ts` |
| AT-S5-08 | BR-32, TD-07 | **Given** sổ cái. **When** chèn bút toán lệch, sửa/xoá posting, hoặc worker nhận lại cùng nến / nến sửa. **Then** DB từ chối bút toán lệch và sửa/xoá; không có khớp trùng; projection khớp tổng sổ cái; property test xanh. | ✅ | `packages/db/src/ledger-schema.db.test.ts`, `packages/trading-core/src/ledger.property.test.ts`, `packages/trading-store/src/ledger.property.db.test.ts`, `apps/worker/src/matcher/matcher.db.test.ts` |
| AT-S5-09 | BR-33, BR-37 | **Given** lệnh còn mở. **When** người dùng huỷ, hoặc phiên chuyển `CLOSED`. **Then** lệnh `cancelled`/`expired`, giải toả đúng phần còn phong tỏa; huỷ lại → 200, huỷ lệnh đã khớp → 409 `ORDER_STATUS_NOT_CANCELLABLE`. | ✅ | `apps/api/src/trading/routes.db.test.ts`, `apps/worker/src/matcher/expiry.db.test.ts` |
| AT-S5-10 | TD-06 | **Given** hai lệnh mua đồng thời vượt tiền, hoặc huỷ đua với khớp. **When** xử lý song song. **Then** chỉ một lệnh được nhận; tiền khả dụng không âm; sổ cái cân. | ✅ | `apps/api/src/trading/routes.db.test.ts`, `apps/worker/src/matcher/matcher.db.test.ts` |
| AT-S5-11 | P2.0b, F-02, BR-23 | **Given** một ngày giao dịch thật. **When** ingest DNSE live từ trước ATO tới sau ATC. **Then** giá, khối lượng, bên mua/bán, pha phiên khớp bảng giá công khai; `/board` toàn thị trường ≥ 55 FPS. | 🟡 | Phiên live 30/11/2026 (`p2-dnse-stream.md` mục "Live session 2026-11-30"): `/board?group=HOSE` 434 dòng, 20 tab, FPS 60 ở phút 3/14/28, 0 socket đóng ✅; giá/KL khớp nến ngày DNSE REST trên 391 mã HOSE (KL thiếu 0,0058%, 0 lệch high/low/close), `seq` không lùi, bên `B`/`S` (`U` cho chỉ số), pha phiên HOSE/HNX/UPCoM/phái sinh đúng giờ; chưa ghi nhận đối chiếu với bảng giá công khai; HNX phiên PLO 14:45–15:00 bị ánh xạ thành `CONT` (sửa ở S7). Phiên live 03/12/2026 (mục "Live session 2026-12-03"): KL thiếu 0,0014% trên 376 mã HOSE, 0 lệch high/low/close, nhưng gián đoạn 09:50–10:06 và 13:33–13:36, không có `livecheck` ở ATC, vẫn chưa đối chiếu bảng giá công khai |

## S6 — Hoàn tất cơ sở, bắt đầu phái sinh (P3 phần 2 → P4) — 3 tuần, gồm Tết

**Mục tiêu:** giao dịch cơ sở dùng được từ web; T+2, cổ tức, đáo hạn CW; lõi phái sinh.

| Backlog | Liên kết | Trạng thái |
|---|---|---|
| P3.6 Job EOD TS (`settle-t2` gọi lại hàm thanh toán đã có từ S5, cổ tức, đáo hạn CW) + `/internal/jobs` + asset Dagster | BR-47…50 | ✅ |
| P3.7 Web: form đặt lệnh, sổ lệnh, danh mục, reset | F-08, F-09, BR-31 | ✅ |
| P3.8 Test tích hợp replay một ngày | | ✅ |
| P4.1 `DerivativesPolicy` | BR-51, BR-52 | ✅ |
| P4.2 `futures_positions`, tài khoản 500 triệu | BR-30 | ✅ |

**Demo:** bán ngay sau mua bị từ chối T+2; cổ tức tiền vào đúng ngày; lệnh long VN30F được chấp nhận đúng ký quỹ.

### Bảng nghiệm thu AT-S6

| ID | Liên kết | Given / When / Then | Trạng thái | Test / bằng chứng |
|---|---|---|---|---|
| AT-S6-01 | P3.6, TD-11 | **Given** worker chạy vai trò `eod`. **When** gọi `POST /internal/jobs/{name}` không token, sai tên, ngày sai, hoặc gọi trùng khi job đang chạy. **Then** 401 / 404 / 400 / 409 `JOB_ALREADY_RUNNING`; gọi đúng → 200 kết quả `success`/`partial`/`failed`. | ✅ | `apps/worker/src/eod/server.test.ts`, `apps/worker/src/eod/jobs.db.test.ts` |
| AT-S6-02 | P3.6, TD-11 | **Given** Dagster. **When** lịch 06:00 và 16:00 chạy. **Then** `trading_settle_t2` → `trading_corporate_actions` → `trading_instrument_expiry` (preopen) và `trading_ledger_reconcile` (EOD) gọi job TS với ngày chạy, ghi `job_runs`; job lỗi làm asset thất bại. | ✅ | `data/tests/test_orchestration.py`, `data/tests/test_trading_jobs.py` (Dagster với job giả); live 30/11/2026: lịch 16:00 tự chạy `nightly_eod`, `trading_reconcile_ledger` `success` 73 tài khoản 0 lệch; kiểm thử âm `/internal/jobs` đạt (401 sai/thiếu token, 404, 400, 1 × 200 + 5 × 409 `JOB_ALREADY_RUNNING`, chỉ bind 127.0.0.1, container Dagster gọi được worker). Lịch 05:30/06:00 không chạy: job và asset cùng tên `corporate_actions_sync` làm code location không load (sửa: job đổi tên `corporate_actions`, `test_definitions_load` gọi `load_all_definitions()`); 3 job sáng launch tay qua Dagster → worker lúc 08:53, đều `success`. Sáng 03/12/2026 cả hai lịch tự chạy: 05:30 `corporate_actions_sync` `success` (24 quan sát, 0 conflict); 06:00 `trading_settle_t2`, `trading_apply_corporate_actions`, `trading_expire_instruments` `success`, `seed_reference` 2.027/2.027 (xong 08:00); 16:00 `nightly_eod` `RUN_SUCCESS`, `trading_reconcile_ledger` 73 tài khoản 0 lệch |
| AT-S6-03 | BR-46, demo S6 | **Given** vừa mua 100 FPT trong ngày D. **When** đặt bán ngay (API và web). **Then** 422 `ORDER_POSITION_INSUFFICIENT`, web báo "cổ phiếu mua chờ về (T+2), khả dụng từ …"; D+2 sau `settle-t2` bán được. | ✅ | `apps/worker/src/integration/replay-day-api.db.test.ts` (API, CI), `apps/web/src/trading/OrderForm.test.tsx` (web hiện thông báo T+2 khi API trả 422), `apps/web/src/trading/order-ticket.test.ts`; `apps/web/e2e/trading.spec.ts` chạy trong CI từ S7 nhưng lệnh bán bị chặn ở kiểm tra phía client, nên từ 2026-12-15 (`fix/backlog`) spec đó gửi thêm cùng lệnh bán thẳng tới API và nhận 422 `ORDER_POSITION_INSUFFICIENT` (xanh local và trên CI, job `Web · Playwright E2E` của PR #43) |
| AT-S6-04 | BR-47, demo S6 | **Given** cổ tức tiền 1.000 đ/cp, GDKHQ 09/01/2030, thanh toán 11/01/2030; tài khoản giữ 100 cp cuối phiên 08/01 (bán ngay ngày GDKHQ). **When** job chạy ngày 10/01 rồi 11/01, rồi chạy lại. **Then** 10/01 không cộng; 11/01 cộng 100.000 đ đúng một lần; người mua ngày GDKHQ không được; thiếu ngày thanh toán → GDKHQ + 15 phiên. | ✅ | `packages/trading-store/src/corporate-actions.db.test.ts`, `apps/worker/src/integration/replay-day-api.db.test.ts` |
| AT-S6-05 | BR-48 | **Given** cổ tức cổ phiếu 15:100, giữ 1.050 cp giá vốn 44.567. **When** job chạy ngày GDKHQ. **Then** +157 cp "chờ về", bán được sau 20 phiên (06/02/2030), giá vốn 38.770. | ✅ | `packages/trading-store/src/corporate-actions.db.test.ts`, `packages/trading-core/src/corporate.golden.test.ts` |
| AT-S6-06 | BR-49 | **Given** CW giá thực hiện 40.000, tỷ lệ 4:1, đáo hạn 14/01/2030, 5 phiên đóng cửa mã cơ sở trước đó bình quân 45.000; giữ 1.000 CW. **When** job chạy ngày đáo hạn. **Then** nhận 1.250.000 − thuế 1.250 = 1.248.750 đ, vị thế CW về 0, mã `expired`; thiếu giá → báo `missingPrices`, không thanh toán; sau ngày GD cuối không đặt lệnh được. | ✅ | `packages/trading-store/src/warrant-expiry.db.test.ts`, `apps/api/src/trading/accounts.db.test.ts` |
| AT-S6-07 | BR-50 | **Given** mã có trạng thái `delisted`. **When** xem danh mục, đặt bán, chạy `expire-instruments`. **Then** vị thế hiện "đóng băng" theo giá đóng cửa cuối; bán bị từ chối; lệnh mở hết hiệu lực và giải tỏa. | ✅ | `apps/api/src/trading/accounts.db.test.ts`, `apps/worker/src/eod/jobs.db.test.ts`, `apps/web/src/trading/portfolio.test.ts` |
| AT-S6-08 | TD §4.4 | **Given** sổ cái và projection. **When** chạy `reconcile-ledger`. **Then** không lệch → `success`; projection bị sửa tay → `failed` kèm `accountId`. | ✅ | `packages/trading-store/src/futures.db.test.ts`, `apps/worker/src/eod/jobs.db.test.ts` |
| AT-S6-09 | F-08, F-09, P3.7 | **Given** người dùng đã đăng nhập ở `/trade`. **When** đặt LO mua, nến chạm giá đến, hủy một lệnh khác. **Then** sổ lệnh tự chuyển "Đã khớp" không cần tải lại (`order_changed`), danh mục hiện KL chờ về + ngày T+2 và lãi/lỗ tạm tính theo giá live (màu theo BR); lệnh hủy về "Đã hủy", tiền phong tỏa về 0. | ✅ | `apps/web/e2e/trading.spec.ts` (khớp live, lãi/lỗ tạm tính + màu, phong tỏa trước khi hủy), `apps/web/src/trading/OrderBook.test.tsx`, `apps/web/src/trading/order-book.test.ts`, `apps/web/src/trading/portfolio.test.ts`, `apps/web/src/trading/TradePage.test.tsx`; E2E chạy trong CI từ S7 (Task E), CI `fb2d05e` xanh (run 46934410375) |
| AT-S6-10 | BR-31 | **Given** tài khoản giai đoạn 1 có lệnh chờ. **When** đặt lại; đặt lại lần nữa trong 7 ngày; sau 7 ngày. **Then** giai đoạn 2 với 1.000.000.000 đ, lệnh chờ bị hủy, giai đoạn 1 vẫn xem được (chỉ đọc); lần 2 → 429 `ACCOUNT_RESET_TOO_SOON`; sau 7 ngày → giai đoạn 3. | ✅ | `packages/trading-store/src/reset.db.test.ts`, `apps/api/src/trading/accounts.db.test.ts`, `apps/web/src/trading/TradePage.test.tsx` (xác nhận → POST → toast, 429); `apps/web/e2e/trading.spec.ts` chỉ chạy local |
| AT-S6-11 | P3.8 | **Given** replay ngày FPT thật (dời sang 07/01/2030). **When** chạy api + worker + job EOD thật qua HTTP. **Then** khớp đúng nến, phí 6.675, T+2 chặn bán, D+2 bán khớp 46.000, cổ tức vào đúng ngày, tiền cuối 1.000.231.825, sổ cái khớp. | ✅ | `apps/worker/src/integration/replay-day-api.db.test.ts` |
| AT-S6-12 | BR-30, P4.2 | **Given** người dùng đã xác thực. **When** `GET /accounts`. **Then** có tài khoản cơ sở 1.000.000.000 đ và phái sinh 500.000.000 đ, độc lập. | ✅ | `packages/trading-store/src/accounts.db.test.ts`, `apps/api/src/trading/accounts.db.test.ts` |
| AT-S6-13 | BR-51, BR-52, demo S6 | **Given** tài khoản phái sinh mới, HĐ VN30F tham chiếu 1.300,0. **When** đặt long 1 LO 1.300,0; 23 HĐ; hai lệnh mở đồng thời vượt ký quỹ; mua 1 rồi bán 1 ở 1.310,0. **Then** chấp nhận, ký quỹ 22.100.000 đ, khả dụng 477.900.000 đ; 23 HĐ → 422 `ORDER_MARGIN_INSUFFICIENT`; chỉ một lệnh đồng thời được nhận; lãi thực hiện +1.000.000 đ, tiền 500.937.815 đ. | ✅ | `packages/trading-core/src/derivatives-policy.test.ts` (kể cả long 22 rồi ba lệnh SELL 22), `apps/api/src/trading/derivatives.db.test.ts`, `apps/worker/src/matcher/futures.db.test.ts`, `packages/trading-core/src/futures.property.test.ts` |
| AT-S6-14 | F-10, Ruling 12 | **Given** HĐ S6FA (GD cuối 16/01/2031) và S6FB. **When** đặt lệnh `VN30F1M` ngày 16/01/2031, gửi lại cùng `clientOrderId` cùng ngày, gửi lại ngày 17/01/2031, đặt `VN30F1M` khi không còn hợp đồng. **Then** lệnh lưu và trả về mã thật S6FA kèm `requestedSymbol` `VN30F1M` (web hiện "VN30F1M → S6FA"); gửi lại cùng ngày → 200 lệnh cũ; qua kỳ đáo hạn → 409 `ORDER_IDEMPOTENCY_KEY_REUSED`; không có hợp đồng → 422 `ORDER_CONTRACT_UNRESOLVED`. | ✅ | `packages/trading-store/src/futures.db.test.ts`, `apps/api/src/trading/futures-alias.db.test.ts`, `apps/web/src/trading/OrderForm.test.tsx` |
| AT-S6-15 | BR-24, ADR-15, Ruling 18 | **Given** CI. **When** một PR sửa `packages/trading-core`, thêm import IO vào trading-core, thêm export không dùng, lộ secret, thêm gói GPL hoặc gói có lỗ hổng. **Then** điểm đột biến dưới ngưỡng → đỏ; depcruise / knip / gitleaks / license / OSV → đỏ với thông báo nêu file; 8 chỉ báo khớp TA-Lib ≤ 1e-6 (khác biệt quy ước được ghi trong `p3-talib-crosscheck.md`). | ✅ | `packages/trading-core/stryker.config.mjs`, `.github/workflows/mutation.yml`, `.github/workflows/ci.yml` (job `quality`), `scripts/license-policy.test.mjs`, `scripts/knip-baseline.test.mjs`, `data/tests/test_indicators_talib.py`; depcruise được chứng minh local bằng vi phạm tạm cho từng rule (commit `fix(quality): make the dependency-cruiser rules actually fire`); các gate chưa được chứng minh trên CI (chưa push); CI xanh trên PR #11 (2026-11-29, run 46259346332): job `quality` (depcruise, knip, licenses, gitleaks, OSV, Semgrep) và `mutation` (Stryker 76,85%, ngưỡng 73) |
| AT-S6-16 | BR-47, BR-48, Ruling 1 | **Given** quan sát cổ tức từ DNSE và CSV. **When** đồng bộ 05:30 và đối chiếu. **Then** DNSE → `single_source`, tự áp dụng vì `primarySource = "dnse"`; CSV → `manual` luôn thắng; quan sát sai (vd ngày chốt trước GDKHQ) bị bỏ qua có cảnh báo, các dòng khác vẫn ghi; `confirmed`/`conflict` còn trong enum nhưng chỉ đạt được khi có hai nguồn tự động (hiện chỉ trong test), `conflict` không bao giờ áp dụng; sau GDKHQ giá điều chỉnh lệch tỷ lệ đã áp dụng hoặc thiếu `adjustment_events` → cảnh báo. | ✅ | `data/tests/test_corporate_actions_reconcile.py`, `data/tests/test_corporate_actions_sync.py`, `data/tests/test_corporate_actions_guards.py`, `data/tests/test_corporate_actions_postcheck.py`, `packages/trading-store/src/corporate-actions.db.test.ts`; vnstock đã gỡ (2026-11-29): không có nguồn đối chiếu độc lập, kiểm chéo duy nhất là hậu kiểm theo `adjustment_events`; live 30/11/2026 (sync launch tay qua Dagster vì lịch 05:30 không chạy, xem AT-S6-02): 20 quan sát DNSE → 20 `single_source`, BQP cổ tức cổ phiếu 7:100 GDKHQ 30/11 được áp dụng, PSL/VLP cổ tức tiền chờ ngày thanh toán; 0 `conflict`; hậu kiểm 16:27 trên 3 mã (BQP, PSL, VLP) 0 cảnh báo |

Ghi chú: `test:e2e` và `test:e2e:trading` không chạy trong CI; mọi bằng chứng E2E trong bảng là chạy local (2026-11-29). 🟡 = bằng chứng chỉ có local hoặc gate chưa được chứng minh.

## S7 — Phái sinh xong, cảnh báo (P4 phần 2 → P5 phần 1)

| Backlog | Liên kết | Trạng thái |
|---|---|---|
| P4.3 `riskCheck` mỗi nến 1m: cảnh báo 80%, đóng bắt buộc 90%, nền tảng `notifications` *(khớp lệnh HĐTL và `DerivativesPolicy` đã xong ở S6)* | BR-54 | ✅ (đã merge, CI `fb2d05e` xanh (run 46934410375)) |
| P4.4 Nến ngày phái sinh từ `ohlcv_1m`, MTM cuối ngày, đáo hạn HĐTL tiền mặt, roll alias `VN30F1M`/`VN30F2M` hằng ngày *(lãi/lỗ thực hiện khi đóng vị thế đã xong ở S6)* | BR-53, BR-55 | 🟡 (đã merge, CI `fb2d05e` xanh (run 46934410375); roll live 18/12/2026 user-only) |
| P4.5 Web phái sinh: vị thế, tỷ lệ ký quỹ, basis live *(sổ lệnh và phiếu lệnh HĐTL đã có ở `/trade` S6)* | F-10 | ✅ (đã merge, CI `fb2d05e` xanh (run 46934410375)) |
| Task E Đưa Playwright E2E (`test:e2e`, `test:e2e:trading`) vào CI với DB seed idempotent | AT-S6-03, AT-S6-09 | ✅ (đã merge, CI `fb2d05e` xanh (run 46934410375)) |
| Task F Xử lý 8 tồn đọng phiên live 30/11/2026 (F1–F8, gồm ngâm bộ nhớ replay 2h F5) | P2.0b, `s7-memory-soak.md` | ✅ (đã merge, CI `fb2d05e` xanh (run 46934410375)) |
| P5.1 DSL điều kiện + validator + bảng `alerts`/`alert_events` + API CRUD | F-11, BR-60, BR-64 | ✅ (đã merge, CI `fb2d05e` xanh (run 46934410375)) |
| P5.2 Alert 1m + alert giá trong `processor` (`AlertEngine`, `PgAlertStore`) + test replay qua restart | BR-61…65 | ✅ (đã merge, CI `fb2d05e` xanh (run 46934410375)) |
| P5.3 Asset `alerts_1d` + `alerts_housekeeping` + CLI `evaluate-alerts` | BR-64, BR-66 | ✅ (đã merge, CI `fb2d05e` xanh (run 46934410375)) |

**Demo:** AC mẫu §6.5 business-spec; "RSI(14) < 30" bắn đúng một lần trên replay.

### Bảng nghiệm thu AT-S7

Trạng thái cập nhật 2026-12-01 (nhánh `feat/p4-s7` → `feat/p5-s7`). Quy ước (`lessons.md` §A): ✅ chỉ khi có bằng chứng chạy CI; bằng chứng local dùng 🟡 kèm lý do.

| ID | Liên kết | Given / When / Then | Trạng thái | Test / bằng chứng |
|---|---|---|---|---|
| AT-S7-01 | BR-53 | **Given** Long 1 @ 1.300,0, giá đóng cửa hợp đồng 1.310,0. **When** chạy `mark-to-market` rồi chạy lại. **Then** hạch toán +1.000.000; tiền 500.968.950 (sau phí 20.000 + thuế 11.050); chạy lại không ghi thêm bút toán. | ✅ | Local PASS: `packages/trading-core/src/futures.golden.test.ts`, `packages/trading-store/src/futures-mtm.db.test.ts` (48/48), `apps/worker/src/eod/jobs.db.test.ts` (45/45), `data/tests/test_orchestration.py` (12/12), Stryker 77,71% ≥ 73; CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-02 | BR-54 | **Given** tiền 60.000.000, short 2 @ 1.300,0. **When** nến 1m đóng 1.320,0 rồi đóng 1.400,0. **Then** 1.320,0 → một `margin_warning` (giới hạn 30 phút); 1.400,0 → thanh lý 1 HĐ (`origin='liquidation'`), tỷ lệ sử dụng 59,5%, một `margin_liquidation`. | ✅ | Local PASS: `packages/trading-core/src/risk.golden.test.ts`, `packages/trading-core/src/risk.property.test.ts`, `apps/worker/src/risk/futures-mark-book.test.ts`, `apps/worker/src/risk/risk-check.db.test.ts` (worker db 44/44), `packages/notification-store/src/notifications.db.test.ts`, `apps/api/src/notifications/routes.db.test.ts` (144/144); CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-03 | BR-55 | **Given** vị thế mở tới ngày giao dịch cuối. **When** chạy `expire-instruments` ở preopen ngày hôm sau rồi chạy lại. **Then** thanh toán tiền mặt theo đóng cửa VN30 (không phí/thuế), vị thế về 0, hợp đồng `expired`, thông báo `futures_settled`; chạy lại idempotent. | ✅ | Local PASS: `packages/trading-core/src/futures.golden.test.ts` (`futures-settlement.json`), `packages/trading-store/src/futures-expiry.db.test.ts` (5/5), `apps/worker/src/eod/jobs.db.test.ts` (46/46); CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-04 | F-10 | **Given** `/trade` chọn tài khoản Phái sinh. **When** mở trang và nhận tick live. **Then** hiển thị vị thế ròng, tỷ lệ sử dụng ký quỹ (vàng ≥ 80%, đỏ ≥ 90%), basis `F − VN30` live. | ✅ | Local PASS: `apps/web/src/trading/DerivativesPanel.test.tsx`, `apps/web/src/trading/derivatives-view.test.ts`, `apps/web/src/lib/futures-basis.test.ts`, `apps/web/src/trading/TradePage.test.tsx` (web 39 file / 251 test + build); CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-05 | BR-60, F-11 | **Given** người dùng có 50 cảnh báo hoạt động. **When** tạo cảnh báo thứ 51, hoặc gửi 4 mệnh đề / chỉ báo lạ / tham số sai. **Then** 422 `ALERT_LIMIT` / 400. | ✅ | Local PASS: `packages/contracts/src/alerts.test.ts` (112/112), `data/tests/test_contracts_alerts.py` (37/37), `apps/api/src/alerts/routes.db.test.ts` (API DB 153/153, gồm kiểm tra đồng thời `FOR UPDATE` RED→GREEN); CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-06 | BR-61, BR-62, BR-65, demo | **Given** replay FPT 2026-11-23, cảnh báo "RSI(14) < 30, 1m, once". **When** phát lại và khởi động lại `processor` giữa chừng. **Then** đúng một `alert_events` + một `alert_fired`; restart không bắn lại. | ✅ | Local PASS: `data/tests/test_alerts_replay.py` (3/3 trên Valkey db 11, fixture `data/tests/fixtures/alerts/fpt_1m_rsi_dip.jsonl`, kèm bằng chứng đột biến RED→GREEN), `data/tests/test_alert_store.py`, `data/tests/test_alert_engine.py`, `data/tests/test_alert_engine_perf.py` (+5,3% p95 overhead ≤ 20% đo local; phép đo cũ chập chờn trên CI, 22–66% ở 5 lần đỏ, sửa cách đo ở `fix/alert-perf-test`); CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-07 | BR-61 | **Given** cảnh báo "Giá ≥ X". **When** tick chạm ngưỡng giữa phút. **Then** bắn ngay trên tick đó, không đợi đóng nến 1m. | ✅ | Local PASS: `data/tests/test_alert_evaluator.py`, `data/tests/test_alert_engine.py` (tick-price `bisect` bắn giữa phút trước khi nến đóng), `data/tests/test_alerts_replay.py`; CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-08 | §7 AC | **Given** cảnh báo "SMA(20) cắt lên SMA(50), 1D" trên FPT. **When** `nightly_eod` chạy. **Then** bắn đúng một lần. | ✅ | Local PASS: `data/tests/test_alerts_daily.py` (`evaluate_daily_alerts`, kèm bằng chứng đột biến thiếu nến RED→GREEN), `data/tests/test_orchestration.py` (`alerts_1d` trong `nightly_eod`, 718 unit + 25 DB/Valkey); CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-09 | BR-64, BR-66 | **Given** cảnh báo quá `expires_at` hoặc gắn mã hủy niêm yết/đáo hạn. **When** job chạy. **Then** chuyển `expired` + `alert_expired` / `instrument_inactive` + `alert_disabled`. | ✅ | Local PASS: `data/tests/test_alerts_daily.py` (`run_alert_housekeeping`, chạy lại idempotent + phát `alerts:changed` & `user:{userId}`), `data/tests/test_orchestration.py` (`alerts_housekeeping` sau `trading_instrument_expiry`); CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-10 | architecture §5.3 | dbt `benchmark_daily`. | ✅ | Hoàn tất ở S9 P6.5 (`feat/p6-5-nav-metrics`, 2026-12-07): seed `data/dbt/seeds/benchmarks.csv` (`VNINDEX`, `VN30`, `HNXINDEX`), model `data/dbt/models/gold/benchmark_daily.sql`, singular test `data/dbt/tests/assert_benchmark_daily_unique.sql`, API fixture `apps/api/test-fixtures/gold-benchmark-daily.sql`; `data/tests/test_benchmark_daily.py` 3/3 passed (gồm `test_api_fixture_matches_model`) |
| AT-S7-11 | AT-S6-03/09 | **Given** DB trống đã migrate trong CI. **When** job `e2e` chạy `test:e2e` + `test:e2e:trading`. **Then** `globalSetup` (`seed.ts`) nạp seed idempotent và cả hai bộ Playwright xanh. | ✅ | Local PASS: `apps/web/e2e/support/seed.ts`, `.github/workflows/ci.yml` (`e2e`), chạy đôi `test:e2e` 5/5 ×2 + `test:e2e:trading` 3/3 ×2 + HTML reporter `CI=true`; CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-12 | BR-53, Ruling 9 | **Given** HĐTL có nến 1m ngày D. **When** `nightly_eod` chạy `futures_daily_bars` trước `trading_mark_to_market` rồi chạy lại. **Then** tạo đúng 1 dòng `ohlcv_1d` (`source='ohlcv_1m'`); chạy lại vẫn 1 dòng; HĐ không có nến 1m không ghi dòng và MTM báo `missingPrices`. | ✅ | Local PASS: `data/tests/test_futures_daily_bars.py`, `data/tests/test_orchestration.py` (601 unit + 17 DB, mypy 0, ruff sạch); CI `fb2d05e` xanh (run 46934410375) |
| AT-S7-13 | BR-55, Ruling 10 | **Given** ingestor chạy qua ngày roll hợp đồng. **When** sang ngày giao dịch đầu tiên sau đáo hạn. **Then** `VN30F1M` tự resolve sang hợp đồng tháng gần mới không cần restart, nhận tick theo mã thật mới, hủy đăng ký mã hết hạn. | 🟡 | Local PASS: `data/tests/test_ingest_alias_roll.py` (7 test mới trong 630 unit); CI `fb2d05e` xanh (run 46934410375); chưa kiểm live roll ngày 2026-12-18 (user-only) |
| AT-S7-14 | Task F | **Given** 8 tồn đọng phiên live 30/11 (F1–F8). **When** chạy kiểm thử và ngâm replay ×60 trong ≥ 2 giờ. **Then** HNX giữ `CLOSED` sau 14:45; lệch giờ auth stream được retry, lỗi auth khác thoát non-zero; dịch vụ Python log INFO; không phục vụ quote `UNKNOWN` ngày cũ; `srs/04` ghi rõ `POST /internal/jobs/{name}` body `{"tradingDate"}`; 32 dòng `source_skipped` được phân loại và khóa test; độ dốc RSS sau làm nóng 30 phút < 5 MiB/h mỗi dịch vụ. | ✅ | Local PASS F1–F8 (`data/tests/test_logging_setup.py`, `test_processor_stale_quotes.py`, `test_dnse_events.py`, `test_session_hours.py`, `test_dnse_stream.py`, `test_ingestor_session.py`, Python 640 passed; F5 ngâm 122 phút `s7-memory-soak.md`: ingestor +0,16, processor +0,05, archiver +2,83 MiB/h đều < 5 MiB/h, Valkey phẳng 234,6 MiB < 256 MiB, 0 OOM); CI `fb2d05e` xanh (run 46934410375) |

## S8 — Thông báo, screener (P5 phần 2 → P6 phần 1)

| Backlog | Liên kết |
|---|---|
| P5.4 `notifications` + `notification_deliveries`, notifier | BR-70…74 |
| P5.5 Email, Telegram, Web Push, in-app | F-12, F-13 |
| P5.6 Web: cảnh báo, chuông thông báo, cài đặt kênh | |
| P6.1 Ingest BCTC + chuẩn hóa `company_type` | BR-82 |
| P6.2 dbt `screener_snapshot` + history | |

**Demo:** "SMA20 cắt lên SMA50" → đúng 1 thông báo mỗi kênh; restart processor không bắn lại.

## S9 — Screener, dashboard, backtest (P6 phần 2 → P7 phần 1)

| Backlog | Liên kết |
|---|---|
| P6.3 DSL lọc → SQL, CSV, bộ lọc mẫu | F-14, F-15, BR-80…85 |
| P6.4 `saved_screens` + `screen-diff` | BR-84 |
| P6.5 NAV, benchmark, `trading-core/metrics` + golden — **chuẩn bị F-31:** `portfolio_nav_daily.currency`, benchmark là tham số, metrics không giả định VND | BR-90, technical-design §4.8, §4.12 |
| P6.6 Web screener + dashboard widget | F-16 |
| P7.1 Xuất Parquet gold | |
| P7.2 Worker backtest + test chống nhìn trước | F-17, BR-100…107 |

**Demo:** lọc "P/E < 12, ROE > 15%, giá trên SMA200"; dashboard vs VN-Index; backtest golden cross VN30 10 năm < 10 s.

## S10 — Thi đấu, vận hành, bàn giao (P7 phần 2 → P8)

| Backlog | Liên kết |
|---|---|
| P7.3 Web backtest | |
| P7.4–7.5 Mùa thi đấu, bảng xếp hạng, admin — **chuẩn bị F-31:** cột `seasons.market` (mặc định `vn`) | F-18, BR-91…96, technical-design §4.10 |
| P8.1 Prometheus, Grafana, Uptime Kuma, sức khỏe dữ liệu | architecture §11 |
| P8.3 Backup + diễn tập restore (`pg_dump`; `wal-g`/R2 sang S18) | |
| P8.5 Rate limit, rà soát bảo mật, điều khoản | BR-07 |
| ~~P8.2, P8.4, P8.6~~ dời sang S18 (quyết định 2026-12-08) | |

**Demo:** chạy local trên replay: đăng ký → giao dịch → cảnh báo → dashboard → backtest → mùa thi đấu và bảng xếp hạng; rate limit trả 429; Grafana hiện metrics; diễn tập restore đạt.

## S11 — Lệnh điều kiện, lịch sự kiện, PWA (P5 bổ sung)

| Backlog | Liên kết |
|---|---|
| F-26 Lệnh điều kiện: cắt lỗ, chốt lời, OCO; bộ kích hoạt trong `matcher` trên `md:bars:1m`, cơ chế đúng một lần như cảnh báo | business-spec §17.7, BR-135…139 |
| F-24 Lịch sự kiện tuần/tháng từ dữ liệu quyền đã đồng bộ + `trading_calendar`; lọc theo watchlist/danh mục; thông báo trước 1 phiên | §17.5, BR-128, BR-129 |
| F-28 (phần PWA) manifest, service worker, cài lên màn hình chính | §17.9, BR-145 |

**Demo:** đặt cắt lỗ cho mã đang giữ, replay giá xuyên ngưỡng → lệnh kích hoạt đúng một lần, kể cả khi restart `matcher`; lịch hiện GDKHQ của mã trong watchlist.

**Trạng thái (2026-12-10, nhánh `feat/s11`, đã merge qua PR #37):** xong cả ba hạng mục, không cắt mục nào. F-26 🟡, vì lệnh điều kiện mới có cho tài khoản cơ sở; HĐTL hoãn theo R2. F-24 ✅. F-28 🟡, vì mới xong phần PWA. Phần demo đã chạy:
- `apps/web/e2e/conditional.spec.ts` đặt cắt lỗ trên replay, cho giá xuyên ngưỡng và kiểm lệnh chuyển "Đã kích hoạt".
- `apps/worker/src/replay-conditional.db.test.ts` và RF1 kiểm lệnh chỉ kích hoạt một lần, kể cả khi replay lại hoặc khởi động lại.
- `apps/web/e2e/calendar.spec.ts` kiểm lịch hiện GDKHQ của mã trong watchlist và mã đang giữ.
Chi tiết ở [`superpowers/archive/conditional-orders-calendar-pwa.md`](superpowers/archive/conditional-orders-calendar-pwa.md).

## S12 — Trang chủ, tin tức (P6 bổ sung)

Đổi chỗ với nhóm biểu đồ của S13 (quyết định 2026-12-11): đưa tin tức lên trước. F-22 đi cùng F-29, vì khối tin nằm trên trang chủ mới và cả hai route công khai dùng chung quyết định prerender/SSR.

| Backlog | Liên kết |
|---|---|
| Chốt cách prerender/SSR cho route công khai (`/`, `/news`, `/blog`) trong technical-design — **làm đầu sprint** | business-spec §14, BR-159 |
| F-29 Tin tức: bảng nguồn/tin/gắn mã, job RSS 15 phút, `/news` có tab khu vực, khối tin trên trang chủ và chi tiết mã. Code đủ 4 khu vực, **chỉ bật `vn`** | §17.10, BR-150…154, BR-160…166 |
| F-22 Trang chủ `/` thay `LandingPage`, trang `/market`: độ rộng, top mã, mã ảnh hưởng chỉ số, heatmap | §17.3, BR-118…122 |

**Demo:** khách mở `/` thấy chỉ số, tổng quan, tin mới VN; tin gắn đúng mã HOSE.

**Trạng thái (2026-12-11, nhánh `feat/s12`, đã merge qua PR #38):** xong ba hạng mục, không cắt mục nào. F-22 ✅; riêng mục mã ảnh hưởng chỉ số bị ẩn theo BR-122 vì thiếu free-float. F-29 🟡: code đủ 4 khu vực nhưng mới seed 2 nguồn `vn` (Vietstock, VnExpress), nguồn quốc tế chờ S14. SEO chọn cách server chèn thẻ head và đoạn HTML tĩnh cho `/`, `/news`, `/market` (BR-159 🟡, phần blog chờ F-30). Demo đã chạy:
- `apps/web/e2e/news.spec.ts`: khách thấy "Tin mới" trên `/`, lọc `/news?symbol=FPT`, khối "Tin liên quan" trên trang mã.
- `data/tests/test_news_store.py` và `test_news_tagging.py`: tin gắn đúng mã HOSE, bỏ từ trong danh sách loại trừ.
- `apps/web/e2e/edge.spec.ts`: `curl` qua Caddy nhận `og:title` và tiêu đề tin đã escape.
Chi tiết ở [`superpowers/archive/news-home-seo.md`](superpowers/archive/news-home-seo.md).

## S13 — Biểu đồ nâng cao, nhật ký (P6 bổ sung)

| Backlog | Liên kết |
|---|---|
| F-21 Đường giá vốn, lệnh chờ (hủy nhanh, kéo đổi giá = hủy + đặt lại), điểm khớp, mốc sự kiện, giá thanh lý HĐTL | §17.2, BR-115…117 |
| F-20 Công cụ vẽ, loại biểu đồ (nến, đường, vùng, Heikin-Ashi), so sánh tối đa 3 mã, lưu cấu hình theo tài khoản và đồng bộ | §17.1, BR-110…114 |
| F-27 Nhật ký giao dịch, thống kê theo lệnh, xuất CSV — **cắt sang S14 đầu tiên nếu trễ** | §17.8, BR-140…142 |

**Demo:** vẽ đường xu hướng ở 1D, mở lại ở 1h trên thiết bị khác vẫn thấy; kéo đường lệnh chờ có bước xác nhận; xuất CSV nhật ký.

**Trạng thái (2026-12-11, nhánh `feat/s13`, đã merge qua PR #39):** xong ba hạng mục, không cắt mục nào (F-27 không phải dời sang S14). F-20 ✅. F-21 🟡: kéo đổi giá trên tài khoản phái sinh hoãn vì đặt lệnh HĐTL chưa nằm trong `trading-store`, và mốc sự kiện vẽ trong nến thay vì trên trục thời gian. F-27 ✅. Demo đã chạy:
- `apps/web/e2e/chart-tools.spec.ts`: vẽ đường ngang ở 1D, mở 1h vẫn thấy; phiên trình duyệt thứ hai nhận hình vẽ mới trong 2 s (RF13; bỏ sự kiện `chart_layout_changed` thì test đỏ).
- `apps/web/e2e/chart-trading.spec.ts`: kéo đường lệnh LO chờ, hộp xác nhận "Đổi giá … thành …?", bấm "Xác nhận" thì lệnh cũ "Đã hủy" và có lệnh chờ mới.
- `apps/web/e2e/journal.spec.ts`: `/journal` có một giao dịch khép kín, lưu ghi chú, tải `orders.csv` có BOM và tiêu đề tiếng Việt.
- `apps/web/e2e/edge.spec.ts` qua Caddy: `PUT`/`GET /chart-layouts` kèm `ETag`, CSV giữ `content-disposition` và BOM; `pnpm e2e:edge` 9/9.
- Chưa đo lại RAM toàn stack: máy dev chỉ còn 2,6 GiB trống trên 15,6 GiB, và S13 không thêm service, container hay tiến trình mới (chỉ thêm route API và trang web). Container lúc chạy edge: valkey 117 MiB, postgres 65 MiB, mailpit 54 MiB, caddy 50 MiB. Phép đo replay 100 mã theo retro S12 dời sang sprint sau.
Chi tiết ở [`superpowers/archive/chart-overlays-journal.md`](superpowers/archive/chart-overlays-journal.md).

## S14 — Blog, spike nguồn, phần còn lại của F-28 (P7–P8 bổ sung)

| Backlog | Liên kết |
|---|---|
| F-30 Blog: soạn Markdown có xem trước, trạng thái nháp → lên lịch → đã đăng → ẩn, ảnh bìa, chuyên mục | §17.11, BR-155…159 |
| Spike nguồn khối ngoại (DNSE) và BCTC nhiều kỳ → làm hoặc bỏ F-23, F-25 | BR-125, BR-130 |
| F-23 Khối ngoại, time & sales (nếu spike đạt) | §17.4, BR-125…127 |
| F-25 Phân tích cơ bản mở rộng (nếu spike đạt) | §17.6, BR-130, BR-131 |
| F-28 phần còn lại: giao diện tối, phím tắt, tùy chỉnh bảng giá, hướng dẫn | §17.9, BR-145 |
| Spike nguồn RSS quốc tế (song song, không chặn): bật khu vực nào qua BR-166 | BR-166 |

**Demo:** bài blog lên lịch tự đăng đúng giờ, có cảnh báo BR-158; khối ngoại hoặc ghi chép lý do bỏ.

**Trạng thái (2026-12-12, nhánh `feat/s14`, đã merge qua PR #40):** spike đạt cả hai nguồn (`docs/superpowers/notes/s14-sources-spike.md`: DNSE `/price/{symbol}/foreign-trading` + kênh `foreign`, Vietcap `/shareholder`), nên làm cả F-23 và F-25; không cắt mục nào theo thứ tự R10 (tour, so sánh ngành, biểu đồ 30 phiên đều giữ). F-30 ✅, F-28 ✅, F-23 🟡 (khung `foreign.G1` chưa kiểm trên phiên live), F-25 🟡 (cổ đông lớn chưa đối chiếu dữ liệu thật). Spike RSS quốc tế (BR-166) nằm ngoài phạm vi plan S14, chủ dự án tự làm. Demo đã chạy:
- `apps/web/e2e/blog.spec.ts`: admin lên lịch bài `market_view` trước 3 s theo giờ VN, khách thấy bài khi tới giờ (mỗi lần xem một context mới vì danh sách cache 60 s), trang bài có cảnh báo BR-158, ảnh bìa 3 MB báo "Ảnh không được vượt quá 2 MB.".
- `apps/web/e2e/trading.spec.ts`: tab "Khớp lệnh" của FPT có dòng trong 10 s (list `trades:` được ghi thẳng vì stack trading không chạy processor). `shortcuts.spec.ts`, `board-columns.spec.ts`: phím tắt và ẩn cột còn sau khi tải lại.
- `pnpm e2e:edge` 10/10: thêm `/blog` và `/blog/<slug>` qua Caddy trả 200 kèm `og:title`.
- Toàn thị trường có khối ngoại HOSE: 1.549 mã khớp + 4 kênh phiên + 434 cổ phiếu HOSE = 1.987/2.000 cặp, 10 kết nối DNSE (fixture `test_stream_scale.py`). Processor ghi time & sales: −2,29% (16 mã) và −0,13% (1.541 mã) thông lượng, dưới ngưỡng dừng 10%. `sync-financials` thêm 1 request mỗi mã (4 → 5), khoảng +10 s mỗi mã. Job khối ngoại đêm khoảng 93 phút cho toàn thị trường (1.000 request/giờ).
- Bundle web: `index` 1.724,83 kB (gzip 536,37) so với 1.673,06 kB (gzip 521,14) trước sprint, +51,77 kB; thêm `marked` 18.3.0, `sanitize-html` 2.18.2 (API) và seed luật thị trường cho `/learn`.
- Chưa đo lại RAM toàn stack: S14 không thêm service hay container; ingestor thêm kết nối và poller trong cùng process.
Chi tiết ở [`superpowers/archive/blog-foreign-fundamentals.md`](superpowers/archive/blog-foreign-fundamentals.md).

## S15 — Quốc tế: spike + Mỹ (P9.0, P9.1)

| Backlog | Liên kết |
|---|---|
| P9.0 Spike điều khoản và dữ liệu (Alpaca, Yahoo, hệ số IEX, rổ realtime, `exchange_calendars`, bảng TSE) — **chặn phần còn lại** | business-spec §18.12 |
| P9.1a Sửa các chỗ hỏng khi có mã quốc tế (kênh WS, CHECK sổ cái, `CASH_UNIT`, `paper_accounts.kind`, `trading_calendar` theo `market`, **lọc `market = 'vn'` ở mọi job dữ liệu VN** kèm test) **trước khi seed mã quốc tế đầu tiên**; rồi `instruments` thêm `market`/`currency`, mã có hậu tố, rule set Mỹ | BR-170…172, BR-177…179, technical-design §4.12 |
| P9.1b Adapter Alpaca (rổ realtime ≤ 30 mã) + job giá trễ 15 phút; trạng thái độ tươi | BR-173…176 |
| P9.1c `AccountPolicy` `international`, ví, đổi tiền theo lần cập nhật tỷ giá kế tiếp, khớp theo BR-182…187 | BR-180…193 |
| P9.1d Watchlist trộn mã, biểu đồ và chỉ báo, dashboard hiệu suất quốc tế, chia tách và cổ tức Mỹ | BR-194…198 |

**Demo:** đổi tiền, mua `AAPL.US` (realtime) và một mã trễ; lệnh không khớp trên nến bắt đầu trước lúc đặt; NAV USD so với S&P 500.

**Trạng thái (2026-12-14, nhánh `feat/s15`, đã merge qua PR #41):** P9.0 và P9.1a–d xong cho thị trường Mỹ, không cắt mục nào theo thứ tự R2 (NAV quốc tế, chia tách/cổ tức Mỹ, nến 1 phút mã realtime đều giữ). `F-31` 🟡: kiểm trực tiếp Alpaca và Yahoo "chưa kiểm" (spike chạy vào thứ Bảy, thị trường đóng), P9.2 và P9.3 chưa làm. Demo chạy trên phát lại một phiên Mỹ ghi sẵn (`pnpm --filter @gemtrade/web test:e2e:international`, cấu hình riêng vì vòng đổi tiền của worker đọc đồng hồ thật): đổi USD → EUR và ngược lại khớp ở dòng `fx_rates` đầu tiên sau lúc đặt, mua `AAPL.US` khớp bằng nến bắt đầu sau lúc đặt, nến bắt đầu trước đó không khớp, NAV USD so với S&P 500.
- Bằng chứng theo phần: cổng Part A (VN không đổi: 0 sửa golden, `turbo test` TS 227 file / 1.413 test, Python 869, `test:db` TS 84 / 647 và Python 316, E2E 18 + 8), cổng Part B (Python 927 test, 360 `test:db`, thông lượng processor VN +0,07 % và −0,27 % với 1.000 cảnh báo, 0 lời gọi mạng trong test), cổng Part C (unit 100 file / 797, `test:db` 88 file / 687, Stryker `trading-core` 80,97 % so với sàn 80,25 %), Task 18 (`trading-core` 338, `trading-store` `test:db` 93, `worker` `test:db` 134, Stryker 81,31 %), Task 19 (`data` 75 test tập trung, `api` hiệu suất 17, `web` dashboard 9), Task 20 (E2E quốc tế 3 lần xanh, `test_us_replay.py` 7), Task 21 (9 test `live` thu thập được).
- Số liệu kiểm toàn bộ cuối sprint: (cập nhật ở Task 23)
- Người thực hiện: Antigravity làm Task 1–17, Claude Code làm Task 18–23, theo subagent-driven development, mỗi task có review riêng và có cổng review cuối Part A, B, C.
Chi tiết ở [`superpowers/archive/international-us.md`](superpowers/archive/international-us.md).

### Bảng nghiệm thu AT-S15

| ID | Liên kết | Given / When / Then | Trạng thái | Test / bằng chứng |
|---|---|---|---|---|
| AT-S15-01 | P9.1a, BR-172 | **Given** `AAPL.US` (`market = 'us'`) nằm cạnh một mã VN. **When** chạy từng job dữ liệu VN, tiến trình processor và các truy vấn danh sách. **Then** không job nào đọc hay ghi mã Mỹ; bảng giá và tổng quan chỉ liệt kê mã VN. | ✅ | `data/tests/test_vn_market_isolation.py` (24), `data/tests/test_vn_processor_isolation.py`, `apps/api/src/market/overview.db.test.ts`, RF1 |
| AT-S15-02 | BR-177 | **Given** lịch XNYS. **When** `build-calendar --market us`. **Then** mỗi ngày có `opens_at`/`closes_at`, 27/11/2026 đóng 13:00 ET (18:00 UTC); check cảnh báo khi còn < 90 ngày tương lai. | ✅ | `data/tests/test_calendar_markets.py`, `data/tests/test_orchestration.py`, RF5 |
| AT-S15-03 | BR-171, BR-173 | **Given** `us_universe.csv`. **When** `seed-international --market us`. **Then** 517 cổ phiếu + `GSPC.US`, 30 mã `US_REALTIME`, không mã dưới 1 USD; mua mã rời rổ bị từ chối, bán mã đang giữ vẫn được. | ✅ | `data/tests/test_us_seed.py`, `apps/api/src/trading/international-account.db.test.ts` (RF13) |
| AT-S15-04 | BR-175, BR-182 | **Given** poller nến trễ lúc 15:44 ET. **When** Alpaca trả nến 15:30. **Then** không lưu nến chưa đủ 15 phút tuổi; hai lượt lỗi liên tiếp → `lost` và lệnh của mã đó không khớp; chạy lại không nhân đôi nến. | ✅ | `data/tests/{test_delayed_poller,test_freshness,test_us_bars_repo}.py`, `apps/worker/src/matcher/international.db.test.ts` (RF6, RF7) |
| AT-S15-05 | BR-176 | **Given** 30 phút không cập nhật trong phiên. **When** đặt lệnh mới. **Then** `422 ORDER_MARKET_DEGRADED`, lệnh chờ được giữ, nến thiếu được bù trước khi trạng thái về `open`. | 🟡 | `data/tests/test_us_ingest.py`, `apps/api/src/trading/international-account.db.test.ts`, `apps/web/src/trading/international/DegradedBanner.test.tsx`; chưa thử với nguồn thật mất rồi trở lại |
| AT-S15-06 | BR-188, BR-190, BR-191 | **Given** người dùng đã xác thực. **When** bấm "Mở tài khoản quốc tế", mua `AAPL.US` khi ví USD hết tiền còn EUR. **Then** 4 ví, USD 100.000; mở lần hai → `409 ACCOUNT_INTERNATIONAL_EXISTS`; mua → `422 ORDER_CASH_INSUFFICIENT`, không tự quy đổi. | ✅ | `apps/api/src/trading/international-account.db.test.ts` (RF12), `packages/trading-store/src/wallets.db.test.ts`, `apps/web/src/trading/international/OpenInternationalCard.test.tsx` |
| AT-S15-07 | BR-189 | **Given** lệnh đổi USD → EUR lúc 10:07. **When** có dòng `fx_rates` lúc 10:00 rồi 10:15; hoặc không có dòng nào sau 60 phút. **Then** khớp ở dòng 10:15 với chênh 0,1 % bất lợi; hết 60 phút → `expired`, tiền nhả; đổi qua lại mất đúng hai lần chênh lệch; từ ví trống bị từ chối. | ✅ | `apps/worker/src/fx/fx-loop.db.test.ts` (RF11), `apps/api/src/trading/fx-orders.db.test.ts`, `packages/trading-core/src/fx.test.ts` |
| AT-S15-08 | BR-182…185, BR-187 | **Given** LO/MKT mua `AAPL.US`. **When** có nến bắt đầu 1 ms trước lúc đặt, rồi nến bắt đầu sau; nến khối lượng 0; nến khối lượng lớn. **Then** nến trước không khớp; MKT khớp ở open + 0,1 % làm tròn bất lợi; khối lượng ≤ 10 % × hệ số (31 IEX, 1 SIP); nến khối lượng 0 không khớp. | ✅ | `packages/trading-core/src/{international.golden,international.property}.test.ts` (RF8–RF10), `apps/worker/src/matcher/international.db.test.ts` |
| AT-S15-09 | BR-180, BR-178 | **Given** mua `AAPL.US` phiên D. **When** bán ngay, bán sau T+1, đặt lệnh ngoài phiên hoặc nửa phiên, lệnh chưa khớp tới giờ đóng cửa. **Then** bán sớm bị từ chối, T+1 theo lịch Mỹ, ngoài phiên → `ORDER_SESSION_CLOSED`, lệnh hết hiệu lực ở giờ đóng cửa; tiền bán dùng ngay. | ✅ | `apps/worker/src/matcher/international.db.test.ts` (RF14), `apps/api/src/trading/international-account.db.test.ts` (RF5) |
| AT-S15-10 | BR-193 | **Given** tài khoản quốc tế có lệnh chờ và lệnh đổi tiền chờ. **When** đặt lại, rồi lần nữa trong 7 ngày. **Then** giai đoạn 2 với 100.000 USD, lệnh chờ bị huỷ, lần hai `429 ACCOUNT_RESET_TOO_SOON`. | ✅ | `apps/api/src/trading/international-account.db.test.ts`, `apps/web/src/trading/ResetAccountDialog.test.tsx` |
| AT-S15-11 | BR-194, BR-195 | **Given** cổ tức 0,27 USD/cp và chia tách 3:2. **When** chạy `apply-corporate-actions`. **Then** cổ tức vào ví USD đúng một lần ngày thanh toán (GDKHQ + 7 nếu thiếu); chia tách tính trên số lượng được hưởng, phần lẻ trả tiền, lệnh chờ bị huỷ; thiếu hụt khi gộp cổ phiếu chỉ ghi log. | 🟡 | `packages/trading-store/src/us-corporate-actions.db.test.ts`, `apps/worker/src/eod/jobs.db.test.ts` (RF15), `data/tests/test_us_corporate_actions.py`; thu hồi thiếu hụt không có; sự kiện Yahoo chưa kiểm live |
| AT-S15-12 | BR-196, BR-197, BR-174 | **Given** watchlist có `FPT` và `AAPL.US`. **When** xem watchlist, mở `/symbol/AAPL.US` và mã trễ. **Then** mỗi mã Mỹ có nhãn độ tươi và giá theo USD; mã realtime có khung 1m, mã trễ từ 15m (`1m`/`5m` → `422`); trục thời gian theo giờ New York. | ✅ | `apps/api/src/watchlist/routes.db.test.ts`, `apps/api/src/market/routes.db.test.ts`, `apps/web/src/watchlist/WatchlistPanel.test.tsx`, `apps/web/src/international/FreshnessBadge.test.tsx` |
| AT-S15-13 | BR-198, BR-192 | **Given** tài khoản quốc tế có NAV nhiều ngày. **When** `international-nav` và `GET /performance?account=international`. **Then** dòng ngày D là ảnh chụp 00:00 UTC; NAV USD so với `GSPC.US` chuẩn hoá 100, một điểm mỗi phiên Mỹ. | ✅ | `data/tests/test_international_nav.py`, `apps/api/src/performance/routes.db.test.ts`, `apps/web/src/pages/dashboard/DashboardPage.test.tsx` |
| AT-S15-14 | Demo S15 | **Given** phát lại phiên Mỹ 2026-06-02. **When** chạy `test:e2e:international`. **Then** đổi USD → EUR và ngược lại, mua `AAPL.US`, nến trước lúc đặt không khớp, NAV USD so với S&P 500. | ✅ | `apps/web/e2e/international.spec.ts` (3 lần xanh, local; job CI `Web · Playwright E2E` xanh trên PR #41) |
| AT-S15-15 | BR-24, P9.1a | **Given** chính sách VN. **When** `cashUnit` thành tham số. **Then** golden VN giữ nguyên từng byte; thông lượng processor VN không giảm. | ✅ | `packages/trading-core/src/cash-unit.test.ts` (RF3), 0 sửa golden ở cổng Part A và C, benchmark Part B |
| AT-S15-16 | BR-173, BR-174, BR-185, P9.0 | **Given** khoá Alpaca và một phiên Mỹ đang mở. **When** owner chạy `pytest -m live data/tests/live/test_us_sources_live.py`. **Then** luồng IEX có ≥ 1 nến trong 3 phút, REST SIP 100 mã có phân trang, `BRK.B` ánh xạ đúng, hệ số IEX 5 mã trong 5…200, độ trễ SIP 0–45 phút, Yahoo FX và `^GSPC` hợp lý. | 🟡 | chưa kiểm: bảng "Live checks" trong `docs/superpowers/notes/s15-international-spike.md` còn trống (4 test Yahoo bị chạy nhầm khi viết Task 21, đạt, vẫn ghi "chưa kiểm") |

Ghi chú: các bằng chứng E2E trong bảng chạy local. 🟡 = thiếu kiểm trực tiếp hoặc còn giới hạn đã ghi ở archive.

## S16 — Quốc tế: châu Âu và Nhật (P9.2)

| Backlog | Liên kết |
|---|---|
| Rule set XETRA, LSE (giá GBX), Euronext Paris, TSE (lô 100, bước giá, biên độ) | BR-172, BR-179, BR-186 |
| Job Yahoo 15 phút cho rổ DAX, FTSE 100, CAC 40, Nikkei 225; chế độ suy giảm + lấy bù nến | BR-175, BR-176 |
| Ví EUR/GBP/JPY, tỷ giá, sự kiện doanh nghiệp châu Âu và Nhật; bật tin `eu`/`jp` nếu qua BR-166 | BR-189, BR-194, BR-195 |

**Demo:** mua `7203.T` theo lô 100 bằng ví JPY; mất nguồn giả lập 30 phút → ngừng nhận lệnh, lấy bù nến và khớp lệnh chờ.

## S17 — Trang thị trường từng sàn, trang tổng quan mã, điểm tin (F-22, F-31)

Quyết định 2026-12-20: làm phần này trước, P9.3 chuyển vào phần đệm.

| Backlog | Liên kết |
|---|---|
| Trang thị trường cho Mỹ, XETRA, LSE, Euronext Paris, TSE với thanh chọn sàn hai tầng | F-22, F-31, BR-200…203, BR-206 |
| Trang tổng quan mã: hiệu suất, chỉ số chính, thông tin giao dịch, cổ tức và chia tách, mã cùng ngành | F-31, BR-201, BR-204…206 |
| Điểm tin ở cuối hai trang; nguồn tin quốc tế (seed ở trạng thái tắt) và gắn mã quốc tế | F-29, BR-161, BR-163, BR-166 |
| Đệm: P9.3, mùa thi đấu gắn thị trường, nếu không kịp thì đầu S18 (**bỏ nếu F-18 bị cắt**) | BR-199 |

**Demo:** chọn EU › LSE, bấm `VOD.L` trên bảng giá, xem trang tổng quan mã và điểm tin.

## Bổ sung 2026-12-20 — Blog cộng đồng (F-30)

Chủ dự án yêu cầu sau S17: người dùng viết bài, thích, bình luận, báo cáo; admin gỡ sau (BR-155 viết lại, BR-207…214). Đã làm xong trên nhánh `feat/community-blog`, chờ merge. P9.3 (BR-199) làm tiếp sau phần này.

## S18 — Vận hành, triển khai, bàn giao (P8 phần cuối)

| Backlog | Liên kết |
|---|---|
| P8.2 Load test replay ×60 + k6, trên đủ tính năng S11–S17 | architecture §10 |
| P8.4 Thuê VPS 8 GB (Hetzner CAX21 / VPS Việt Nam), Caddy TLS, `TRUST_PROXY`, CSP/HSTS, deploy, CI/CD | ADR-18, ADR-20 |
| Phần còn lại của P8.1 (metrics Python) và P8.3 (`wal-g`, backup lên R2) | architecture §11 |
| P8.6 Tài liệu as-built, báo cáo đồ án | |

**Demo cuối:** hệ thống chạy trên VPS công khai; kịch bản demo đầy đủ từ đăng ký → giao dịch → cảnh báo → dashboard → backtest → bảng xếp hạng, cộng các tính năng S11–S17 đã giữ lại.

---

## Theo dõi rủi ro theo sprint

| Kiểm tra cuối sprint | Nếu không đạt |
|---|---|
| S1: có dữ liệu CW/HĐTL từ DNSE? | Nhập tay danh mục ở P2.10 |
| S3: spike DNSE thành công? | P2 dùng replay + Binance; nguồn thật làm song song |
| S3: RAM laptop đủ cho cả stack + Dagster? | Tắt bớt service khi dev; đo lại trước khi chọn VPS ở P8 |
| S5: còn chậm > 1 tuần? | Cắt F-18 (thi đấu) ngay, không đợi cuối kỳ |
| S7: còn chậm > 1 tuần? | Cắt thêm Web Push, rồi phái sinh |
| S12: chưa chốt prerender/SSR cho route công khai? | Ra mắt `/`, `/news` dạng SPA trước, SEO (BR-159) để S14 |
| S13: biểu đồ (F-20, F-21) chậm? | Dời F-27 sang S14 trước, rồi phần so sánh 3 mã của F-20 |
| S14: spike F-23/F-25 không có nguồn? | Bỏ chức năng đó (BR-125, BR-130), dồn thời gian cho F-28 |
| S15: Yahoo hoặc Alpaca chặn truy cập, hay yêu cầu gỡ? | Rủi ro điều khoản đã chấp nhận (business-spec §18.11); tạm dừng thị trường mất nguồn, giữ các thị trường còn lại |
| S15: còn chậm > 1 tuần? | Cắt P9.3, rồi P9.2 |
| Mỗi sprint S11–S17: kiểm "giống production" không đạt (vượt 8 GB, lỗi sau proxy)? | Sửa ngay trong sprint đó, không dồn sang S18 |
| S17: còn chậm > 1 tuần? | Cắt P9.3 để giữ nguyên S18; S18 không bị cắt vì là điều kiện bàn giao |

## Retro

_(ghi sau mỗi sprint)_

### S15 (2026-12-14)

- **Tốt:** làm Part A trước (mọi job VN lọc `market = 'vn'`, mỗi job một test "bỏ qua `AAPL.US`") nên không mã Mỹ nào vào DB khi VN chưa được bảo vệ; golden VN không sửa chữ nào. Bằng chứng RED cho RF1–RF15 và ba cổng review (Part A, B, C) bắt được lỗi thật: giá vốn âm sau chia tách, lệnh Mỹ không hết hạn khi qua ngày, NAV quốc tế lệch phiên với S&P 500, thiếu ca kiểm thử hoàn tiền giữ chỗ khi lệnh MKT khớp một phần. Thông lượng processor VN không đổi dù thêm `ingest-us`. Triển khai: Antigravity làm Task 1–17, Claude Code làm Task 18–23, theo subagent-driven development, mỗi task review riêng.
- **Chưa tốt:** không có phiên Mỹ thật: spike chạy thứ Bảy nên luồng IEX, độ trễ SIP và hệ số IEX (31, đo một mã một ngày) đều dựa trên fixture và chưa kiểm. Vòng đổi tiền của worker đọc đồng hồ thật nên E2E phải có cấu hình riêng và chờ tới 60 giây. Lệnh đổi tiền khớp không phát sự kiện nên ví và danh sách đổi tiền chỉ làm mới khi mở lại trang. Chạy song song nhiều bộ `pytest` dùng chung `gemtrade_test` gây deadlock. Giờ VN của phiên Mỹ ghi sai trong ghi chú spike và `live_checks.py`. Người viết Task 21 chạy nhầm 4 test Yahoo (không cần khoá, đạt).
- **Thay đổi:** owner chạy bộ kiểm trực tiếp ngày Mỹ giao dịch đầu tiên và điền bảng "Live checks" trước khi bật `us-ingestor` mặc định; xoay khoá Alpaca đã dán vào chat. Chạy `pytest` của `data` một mình, không song song. Thêm `FX_POLL_MS` để E2E không phải chờ 60 giây. Phát sự kiện `user:{id}` khi lệnh đổi tiền khớp. Quyết định ở S16 có cần nguồn dự phòng Yahoo cho nến trễ Mỹ.

### S14 (2026-12-12)

- **Tốt:** spike nguồn ở đầu sprint giữ được cả F-23 lẫn F-25 mà không phải lấy nguồn khác. Một hàm render + lọc Markdown dùng chung cho preview, API và trang SEO, nên chỉ có một ranh giới XSS (review fuzz 21 payload, đều an toàn). Bài lên lịch đăng lúc đọc (`publish_at <= now()`), không cần job. Đủ bằng chứng RED cho RF1–RF12. Review cuối mỗi phần bắt được lỗi thật: poller kẹt vì một mã lỗi xác thực, quota DNSE thật không dừng job, phím tắt vẫn chạy sau hộp thoại, sửa cột bảng giá mất khi rời trang trong 500 ms.
- **Chưa tốt:** ánh xạ `foreign.G1` chỉ dựa vào SDK và spike, chưa thấy khung thật. Tour người mới phủ lên mọi spec E2E tạo người dùng mới, phải sửa helper chung. Ảnh > 2 MiB: API trả 413 trước khi đọc hết thân nên proxy dev cắt kết nối, người dùng chỉ thấy lỗi chung; đã chặn trên trình duyệt. Máy dev bị một tiến trình `cygpath` ngoài phiên chiếm CPU nên test cuộn `BoardTable` (3,1 s → 6–15 s) và một test Dashboard quá thời gian khi chạy cả bộ; chạy riêng thì xanh. Commit `fd73531` ghi nhầm BR-145 cho cột "Mã" cố định (đã sửa trích dẫn ở `f079ff2`).
- **Thay đổi:** kiểm `foreign.G1` trên một phiên live trước khi bật mặc định ở production; chạy một lần `sync-foreign-flows --backfill-from 2026-05-01`. Trang có lớp phủ toàn màn hình phải có cách tắt cho E2E ngay từ đầu. Test hiệu năng dựa trên thời gian nên đo thời gian thực hiện thay vì dùng timeout cố định.

### S13 (2026-12-11)

- **Tốt:** thư viện vẽ `lightweight-charts-drawing@0.11.1` chỉ được gọi qua lớp `DrawingLayer`, nên test web chạy với bản giả và có thể thay thư viện mà không sửa trang. Sửa lệnh dùng lại `placeBaseOrderInTx` đã đưa vào `trading-store` từ S11, nên lệnh mới qua đủ kiểm tra BR-36/BR-37 mà không phải viết lại. Đủ bằng chứng RED cho RF1–RF13. Review giữa sprint bắt được một lỗi thật: đổi giá lệnh mua làm mồ côi chân cắt lỗ/chốt lời gắn kèm; đã sửa và có test.
- **Chưa tốt:** bán cơ sở phải chờ T+2 nên E2E nhật ký phải gieo lệnh khớp thẳng vào DB. Nến FPT trong DB dev (2024, ~100.000 đ) cách xa giá replay (~44.000 đ), nên E2E kéo đường lệnh phải kéo từng pixel. Chạy toàn bộ test web song song trên máy dev bị chập chờn do tải (file lỗi chạy riêng thì xanh). Test `trading.spec.ts` "reset starts period 2" đỏ trên máy dev: đồng hồ Postgres trong Docker nhanh hơn máy 2,3 s, giai đoạn 1 chỉ mở đặt lại từ `createdAt` (giờ DB), còn `ResetAccountDialog` so với `Date.now()` một lần lúc render nên nút khoá mãi; đã sửa bằng `useUnlocked` (tự render lại đúng giờ mở khoá). Thêm `chart-trading` làm config trading vượt tier `auth` 5 lượt/phút/IP (mọi spec cùng `127.0.0.1`, bucket giữ qua các lần chạy trong Valkey db 13); đã cho mỗi spec một IP giả riêng như config default.
- **Thay đổi:** dời đặt lệnh HĐTL vào `trading-store` để mở kéo đổi giá phái sinh. Gieo nến 2030 cho FPT trong E2E giao dịch để biểu đồ và replay cùng thang giá. Đo RAM replay 100 mã khi máy dev đủ trống. Đã sửa trong S13 các lỗi Windows ghi ở retro S11: script `test:db`, `test` (loại DB test), `data` pytest, `contracts:check`, `knip:check`, `licenses:check`, `db:codegen`, build api chạy được cả `cmd` lẫn `sh`; `.gitattributes` giữ LF cho `.husky`, `*.sh` và file sinh của `contracts:gen`; pytest chạy đủ trên Windows; test web không còn cần `NODE_OPTIONS` trên Node ≥ 25.

### S12 (2026-12-11)

- **Tốt:** đổi chỗ S12 ↔ S13 không chạm việc nào khác. RED đủ RF1–RF10. Chạy cả web unit đã bắt được một vòng lặp render ở trang chủ (`useMe` gọi hai lần) trước khi lên production. Kiểm "giống production" đạt: `pnpm e2e:edge` 8/8, có kiểm SEO qua proxy. RAM toàn stack với replay 30 mã đạt đỉnh 2,38 GiB / 8 GiB (S11 với 1 mã: 2,26 GiB); tốn nhiều nhất vẫn là dagster-daemon (0,59), dagster-webserver (0,33) và ingestor (0,31).
- **Chưa tốt:** `feedparser` phải bỏ vì kéo theo gói license PSF ngoài allowlist; parser tự viết chỉ đọc RSS 2.0 và Atom. Test DB Python và TS dùng chung `gemtrade_test` nên dữ liệu sót lại phá test của bên kia. Máy dev thiếu RAM khi vừa chạy cả stack vừa chạy test.
- **Thay đổi:** kiểm điều khoản của Vietstock và VnExpress trước khi bật lịch `news_fetch_schedule`. Tách DB test cho pytest và TS. Từ S13 đo RAM bằng replay từ 100 mã trở lên.

### S11 (2026-12-10)

- **Tốt:** chuyển việc đặt lệnh cơ sở vào `@gemtrade/trading-store` (R8) mà không phải sửa assertion nào trong bộ test trading của api (RF8). Có đủ 12 bằng chứng RED (RF1–RF12). Kiểm "giống production" đạt: `pnpm e2e:edge` qua Caddy được 7/7 (cookie Secure, WS `wss`, giới hạn theo IP thật của client, service worker trên HTTPS). Toàn stack ở các profile `realtime`, `batch`, `monitoring`, `edge` chạy replay ×10 đạt đỉnh 2,26 GiB trên ngân sách 8 GiB; tốn nhiều nhất là dagster-daemon (0,55), dagster-webserver (0,33) và ingestor (0,27).
- **Chưa tốt:** đồng hồ replay chỉ chạy tới, nên các spec Playwright dùng chung một worker phải xếp giờ theo thứ tự cố định. Script `test:db`, `pnpm test` (data), `contracts:check`, `knip:check` và `db:codegen` hỏng trên Windows vì quoting. Phép đo RAM chỉ có một mã, nên đó là mức sàn, chưa phải phép thử tải.
- **Thay đổi:** spec E2E mới phải khai giờ replay trong config. Đưa các script trên về dạng chạy được cả hai hệ điều hành. Ở S12 đo lại RAM bằng replay nhiều mã.
