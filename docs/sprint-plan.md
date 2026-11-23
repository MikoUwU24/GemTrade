# GemTrade — Kế hoạch sprint

> **Trạng thái:** v0.1 · 2026-11-21 · chia lộ trình ≈ 20 tuần (P0–P8) thành 10 sprint 2 tuần + 1 tuần đệm Tết; thêm 2 sprint (S11–S12: P9 cổ phiếu quốc tế, D5) + 2 tuần đệm — tổng 12 sprint.
> **Đầu vào:** `docs/business-spec.md` (§14 lộ trình, thứ tự cắt), `docs/technical-design.md` (lựa chọn kỹ thuật, §9 spike), `docs/architecture.md`.
> **Plan chi tiết TDD** của từng phase được viết ngay trước khi phase bắt đầu, lưu local ở `docs/superpowers/plans/` (không commit, theo quy ước repo), rồi gộp vào `docs/superpowers/archive/` khi ship.

## Quy ước

- **Độ dài sprint:** 2 tuần, thứ Hai → Chủ nhật tuần sau. Một người làm chính.
- **Đầu sprint (thứ Hai):** chọn backlog từ bảng dưới, viết hoặc cập nhật plan chi tiết của phase.
- **Cuối sprint (thứ Sáu tuần 2):** demo trên **replay** (không phụ thuộc giờ giao dịch thật); ghi retro 3 dòng (tốt / chưa tốt / thay đổi) vào cuối file này.
- **Definition of Done của một hạng mục:** test xanh (unit + tích hợp với Postgres thật) · CI xanh · chạy được trên replay · archive cập nhật trước khi push (`archive-before-push`).
- **Nhánh:** mỗi phase một nhánh `feat/pN-<tên>`, merge vào `main` khi demo phase đạt.
- **Khi trễ:** cắt theo thứ tự F-18 thi đấu → F-13 Web Push → F-10 phái sinh → F-17 backtest. Không cắt test, data quality, chức năng M.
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
| S10 | 05/04 – 18/04 | P7 → P8 | Thi đấu; vận hành, triển khai, tài liệu |
| S11 | 19/04 – 02/05/2027 | P9 | Spike nguồn; dữ liệu, tỷ giá, lịch theo sàn; tài khoản và khớp lệnh quốc tế |
| S12 | 03/05 – 16/05/2027 | P9 | Cổ tức/split, NAV + bảng xếp hạng, stream Mỹ, web, cảnh báo |

Tết Nguyên đán 2027 rơi vào khoảng 06/02 → S6 kéo dài 3 tuần với khối lượng của 2 tuần.

Đệm P9: 17/05 – 30/05/2027.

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
| P1.1 `packages/contracts` (Zod → JSON Schema → pydantic, `contracts:check`) | TD-01 |
| P1.2 Golden vectors 8 chỉ báo | BR-24, BR-25 |
| P1.3 `packages/indicators-ts` | F-05, F-06 |
| P1.4 Indicator Python (batch + tăng dần) | |
| P1.5 Sự kiện quyền + `ohlcv_1d_adjusted` (dbt) | BR-21 |
| P1.7 `packages/db` (Kysely) + `apps/api`: `/bars`, `/instruments`, OpenAPI | TD-02, TD-09 |

**Demo:** `curl /api/v1/bars?symbol=FPT&tf=1D&adjusted=true`; test golden xanh ở cả hai ngôn ngữ.

## S3 — Biểu đồ, Dagster, mở đầu realtime (P1 phần 2 → P2)

**Mục tiêu:** người dùng xem biểu đồ có chỉ báo trên web; DAG ngày chạy trong Dagster; có replay.

| Backlog | Liên kết |
|---|---|
| P1.6 Dagster: asset hóa job P0 + chỉ báo + sự kiện quyền + data quality | TD-11 |
| P1.8 `apps/web`: tìm mã, Lightweight Charts, 1D/1W/1M, gốc/điều chỉnh, 8 chỉ báo | F-03, F-04 |
| P1.9 Spike RAM trên máy đích | §9 #3 |
| P2.0 **Spike DNSE** (tick/giây, HĐTL, CW, sự kiện phiên) | §9 #2 |
| P2.1 Contracts `Tick`, `Bar`, `SessionEvent`, frame WS | architecture §5.7 |
| P2.2 Replay + Binance, `MarketClock` | TD-04 |

**Demo:** mở FPT bật Bollinger + RSI; Dagster UI hiển thị DAG; replay phát tick vào `md:ticks`.

## S4 — Realtime, tài khoản, watchlist (P2)

**Mục tiêu:** bảng giá cập nhật trực tiếp; người dùng đăng ký, có watchlist đồng bộ.

| Backlog | Liên kết |
|---|---|
| P2.3 `ingestor` DNSE + SSI, failover; `archiver` | ADR-11 |
| P2.4 `processor`: tick → bar 1m, `quote:*`, `latest_prices`, `md:bars:1m` | |
| P2.5 `ohlcv_1m` + continuous aggregates; chuỗi `VN30F1M` | BR-22 |
| P2.6 WS gateway | ADR-12, ADR-13 |
| P2.7 Auth (đăng ký, xác thực email, đăng nhập, khóa, xóa) | F-01, BR-01…07 |
| P2.8 Watchlist có `version` | F-07, BR-10…12 |
| P2.9 Bảng giá ảo hóa, nến 1m live, trang CW/HĐTL | F-02 |
| P2.10 Danh mục CW/HĐTL | business-spec §15 |

**Demo:** replay ×10, hai tab cùng giá; tắt nguồn chính → failover < 45 s; đăng ký → watchlist đồng bộ hai tab.

## S5 — Giao dịch cơ sở phần lõi (P3 phần 1)

**Mục tiêu:** đặt lệnh, phong tỏa, khớp LO/MP theo nến 1m với sổ cái cân.

| Backlog | Liên kết |
|---|---|
| P3.1 `market_rule_sets` + seed + golden rules | TD-05 |
| P3.2 `packages/trading-core` + `BasePolicy` | ADR-15, ADR-17 |
| P3.3 Migration giao dịch + sổ cái kép + trigger cân | technical-design §4.4 |
| P3.4 API đặt/hủy lệnh, khóa tài khoản | BR-33…39, TD-06 |
| P3.5 `apps/worker` matcher | BR-40…45, ADR-16 |

**Demo:** replay một ngày: LO mua FPT khớp đúng nến chạm giá, phí đúng; property test sổ cái xanh.

## S6 — Hoàn tất cơ sở, bắt đầu phái sinh (P3 phần 2 → P4) — 3 tuần, gồm Tết

**Mục tiêu:** giao dịch cơ sở dùng được từ web; T+2, cổ tức, đáo hạn CW; lõi phái sinh.

| Backlog | Liên kết |
|---|---|
| P3.6 Job EOD TS (`settle-t2`, cổ tức, đáo hạn CW) + `/internal/jobs` + asset Dagster | BR-47…50 |
| P3.7 Web: form đặt lệnh, sổ lệnh, danh mục, reset | F-08, F-09, BR-31 |
| P3.8 Test tích hợp replay một ngày | |
| P4.1 `DerivativesPolicy` | BR-51, BR-52 |
| P4.2 `futures_positions`, tài khoản 500 triệu | BR-30 |

**Demo:** bán ngay sau mua bị từ chối T+2; cổ tức tiền vào đúng ngày; lệnh long VN30F được chấp nhận đúng ký quỹ.

## S7 — Phái sinh xong, cảnh báo (P4 phần 2 → P5 phần 1)

| Backlog | Liên kết |
|---|---|
| P4.3 `riskCheck` mỗi nến 1m: cảnh báo 80%, đóng bắt buộc 90% | BR-54 |
| P4.4 MTM cuối ngày, đáo hạn HĐTL | BR-53, BR-55 |
| P4.5 Web phái sinh: tỷ lệ ký quỹ, basis | F-10 |
| P5.1 DSL điều kiện + validator | F-11 |
| P5.2 Alert 1m + alert giá trong `processor` | BR-61…65 |
| P5.3 Asset `alerts_1d` | |

**Demo:** AC mẫu §6.5 business-spec; "RSI(14) < 30" bắn đúng một lần trên replay.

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
| P6.5 NAV, benchmark, `trading-core/metrics` + golden | BR-90 |
| P6.6 Web screener + dashboard widget | F-16 |
| P7.1 Xuất Parquet gold | |
| P7.2 Worker backtest + test chống nhìn trước | F-17, BR-100…107 |

**Demo:** lọc "P/E < 12, ROE > 15%, giá trên SMA200"; dashboard vs VN-Index; backtest golden cross VN30 10 năm < 10 s.

## S10 — Thi đấu, vận hành, bàn giao (P7 phần 2 → P8)

| Backlog | Liên kết |
|---|---|
| P7.3 Web backtest | |
| P7.4–7.5 Mùa thi đấu, bảng xếp hạng, admin | F-18, BR-91…96 |
| P8.1 Prometheus, Grafana, Uptime Kuma, sức khỏe dữ liệu | architecture §11 |
| P8.2 Load test replay ×60 + k6 | architecture §10 |
| P8.3 Backup + diễn tập restore | |
| P8.4 Thuê VPS 8 GB (Hetzner CAX21 / VPS Việt Nam), deploy, CI/CD | ADR-18, ADR-20 |
| P8.5 Rate limit, rà soát bảo mật, điều khoản | BR-07 |
| P8.6 Tài liệu as-built, báo cáo đồ án | |

**Demo cuối:** hệ thống chạy trên VPS công khai; kịch bản demo đầy đủ từ đăng ký → giao dịch → cảnh báo → dashboard → backtest → bảng xếp hạng.

---

## S11 — Dữ liệu và khớp lệnh quốc tế (P9 phần 1)

**Mục tiêu:** nến ngày, tỷ giá, lịch theo sàn cho mã quốc tế; tài khoản quốc tế đặt lệnh và khớp theo nến ngày.

| Backlog | Liên kết |
|---|---|
| P9.0 ✅ Spike nguồn — **đã làm sớm trong S1** (2026-11-23) | technical-design §9 #5, ADR-24 |
| P9.1 Migration `instruments`, `trading_calendar(exchange, date)`, `fx_rates`, `paper_accounts.kind`, `fills.fx_rate` | TD-14, TD-15 |
| P9.2 Adapter Yahoo (chính) + Massive, Alpha Vantage (đối chiếu); bước đối chiếu và ngưỡng an toàn; seed danh mục | BR-110, BR-122, BR-123, ADR-24 |
| P9.3 Tỷ giá ECB; lịch `exchange_calendars` | BR-117, TD-15 |
| P9.4 Dagster ingest + quality theo sàn quốc tế | architecture §5.4 |
| P9.5 `InternationalPolicy` + golden fixtures | BR-111…117 |
| P9.6 Job khớp theo nến ngày; API đặt lệnh quốc tế | ADR-21 |

**Demo:** đặt LO mua `NASDAQ:AAPL` trên replay, chạy job khớp sau nến ngày → khớp đúng BR-112/113, tiền USD giảm đúng phí 0,1%.

## S12 — Tài khoản quốc tế hoàn chỉnh (P9 phần 2)

**Mục tiêu:** cổ tức/split, NAV và bảng xếp hạng chung, giá Mỹ chỉ-để-xem, giao diện web, cảnh báo.

| Backlog | Liên kết |
|---|---|
| P9.7 Cổ tức tiền, split | BR-118 |
| P9.8 NAV USD sau US close, TWR, bảng xếp hạng chung | BR-119, BR-96 |
| P9.9 Cảnh báo theo nến ngày | BR-121 |
| P9.10 Stream Alpaca theo nhu cầu, trường `freshness` — cắt được | BR-120, ADR-23 |
| P9.11 Web: nhóm US/EU/JP, trang mã, form lệnh, tài khoản quốc tế, nhãn freshness | F-20 |
| P9.12 Archive as-built + README | |

**Demo:** tài khoản quốc tế lên bảng xếp hạng chung; trang `NASDAQ:AAPL` hiện nhãn IEX realtime / trễ ~15s.

---

## Theo dõi rủi ro theo sprint

| Kiểm tra cuối sprint | Nếu không đạt |
|---|---|
| S1: có dữ liệu CW/HĐTL từ DNSE? | Nhập tay danh mục ở P2.10 |
| S3: spike DNSE thành công? | P2 dùng replay + Binance; nguồn thật làm song song |
| S3: RAM laptop đủ cho cả stack + Dagster? | Tắt bớt service khi dev; đo lại trước khi chọn VPS ở P8 |
| S5: còn chậm > 1 tuần? | Cắt F-18 (thi đấu) ngay, không đợi cuối kỳ |
| S7: còn chậm > 1 tuần? | Cắt thêm Web Push, rồi phái sinh |
| S11: `yfinance` gãy hoặc bị chặn kéo dài? | Mỹ chuyển sang Massive; châu Âu/Nhật hoãn khớp, demo bằng replay từ bronze |
| S11: Alpaca không cho hiển thị IEX? | Bỏ P9.10 |

## Retro

_(ghi sau mỗi sprint)_
