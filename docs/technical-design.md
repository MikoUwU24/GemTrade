# GemTrade — Thiết kế kỹ thuật & các lựa chọn đã chốt

> **Trạng thái:** v0.1 · 2026-11-21 · bản dành cho developer trước khi bắt tay vào code.
> **Đầu vào:** `docs/business-spec.md` (nghiệp vụ, mã BR-xx, F-xx) và `docs/architecture.md` (kiến trúc tổng thể, đặc tả truyền tải §5.7).
> **Quan hệ giữa các tài liệu:** business-spec trả lời *làm gì*; architecture trả lời *hệ thống gồm những khối nào*; tài liệu này trả lời *mỗi chức năng được làm bằng gì, chạy ở đâu, vì sao chọn vậy*. Khi mâu thuẫn: business-spec thắng về nghiệp vụ, tài liệu này thắng về kỹ thuật (architecture.md sẽ được cập nhật theo).
>
> Ký hiệu trạng thái: **✅ Chốt**. Mọi quyết định trong tài liệu đã được xác nhận ngày 2026-11-21 (§12).

---

## 0. Tóm tắt cho developer (đọc 2 phút)

| Câu hỏi | Trả lời |
|---|---|
| Có mấy process? | 7 process ứng dụng + Postgres + Valkey + Caddy (§2). |
| Ngôn ngữ nào làm gì? | **Python:** mọi thứ *dữ liệu thị trường đi vào và được biến đổi* (ingest, tick→bar, chỉ báo, cảnh báo, batch, backtest). **TypeScript:** mọi thứ *người dùng chạm vào và tiền ảo* (API, WebSocket, giao dịch giả lập, thông báo, web). |
| Nguồn sự thật của schema? | `db/migrations/*.sql` (dbmate). Không ORM sinh schema. |
| Nguồn sự thật của message / DSL? | Zod trong `packages/contracts` → sinh JSON Schema → sinh pydantic cho Python. |
| Nguồn sự thật của luật thị trường? | Bảng `market_rule_sets` (có ngày hiệu lực), seed từ `packages/contracts/market-rules/seed.json`. |
| Giá và tiền lưu thế nào? | Số nguyên. Tiền = VND (`bigint`). Giá = số nguyên + `price_scale` theo mã (cổ phiếu 0, chỉ số 2, HĐTL 1). |
| Thời gian? | DB lưu `timestamptz` (UTC). Ngày giao dịch là `date` theo giờ VN. Logic nghiệp vụ **không bao giờ gọi đồng hồ hệ thống trực tiếp** — nhận `now` từ `MarketClock` (để replay chạy đúng). |
| Chống trùng ở đâu? | Mọi tác động có khóa idempotency trong DB: `orders(account_id, client_order_id)`, `fills(order_id, bar_ts)`, `alert_events(alert_id, bar_ts)`, `ledger_journals(idempotency_key)`. |
| Hai ngôn ngữ cùng tính một thứ thì sao? | Có **golden fixtures** chung trong `packages/contracts/fixtures/` (chỉ báo, phí/thuế/bước giá, chỉ số hiệu suất); cả hai bộ test đọc cùng file. |

---

## 1. Tài khoản cơ sở và tài khoản phái sinh khác nhau thế nào

### 1.1 Về nghiệp vụ

Ở Việt Nam, nhà đầu tư thật cũng có hai tài khoản tách biệt: tài khoản chứng khoán cơ sở và tài khoản giao dịch phái sinh (tiền ký quỹ nằm ở VSDC). GemTrade mô phỏng đúng sự tách biệt đó (BR-30).

| Khía cạnh | Tài khoản **cơ sở** | Tài khoản **phái sinh** |
|---|---|---|
| Sản phẩm | Cổ phiếu, ETF, chứng quyền (CW) | Hợp đồng tương lai chỉ số VN30 (`VN30F…`) |
| Bản chất | **Mua đứt tài sản**: trả đủ 100% tiền, nhận về chứng khoán | **Cam kết** mua/bán chỉ số VN30 ở một giá vào ngày đáo hạn; không sở hữu gì cả |
| Vốn ảo ban đầu | 1.000.000.000 đ | 500.000.000 đ |
| Chiều giao dịch | Chỉ mua trước, bán sau (long-only) | **Mua (long) hoặc bán khống (short)** |
| Đòn bẩy | Không (1×) | Chỉ ký quỹ ~17% giá trị → đòn bẩy ~5,9× |
| Kiểm tra khi đặt lệnh | Mua: tiền khả dụng ≥ giá trị + phí. Bán: chứng khoán khả dụng ≥ khối lượng | Lệnh **mở thêm** vị thế: tài sản ký quỹ khả dụng ≥ ký quỹ yêu cầu. Lệnh **đóng bớt** vị thế: không cần ký quỹ |
| Thanh toán | T+2: cổ phiếu mua hôm nay bán được từ phiên T+2 | T+0: mở và đóng ngay trong ngày |
| Lãi/lỗ | Chỉ thành tiền khi **bán**; trước đó là lãi/lỗ tạm tính | **Hằng ngày (mark-to-market):** cuối mỗi phiên, lãi/lỗ so với giá thanh toán được cộng/trừ thẳng vào tiền |
| Lỗ tối đa | Bằng số tiền đã bỏ ra | **Có thể vượt ký quỹ** → cần cảnh báo 80% và tự đóng vị thế 90% (BR-54) |
| Đơn vị giá | VND (bước 10/50/100 đ) | Điểm chỉ số (bước 0,1 điểm); 1 điểm = 100.000 đ |
| Phí | % giá trị khớp (0,15%) + thuế bán 0,1% | Cố định theo hợp đồng (20.000 đ/HĐ/chiều) + thuế theo giá trị danh nghĩa |
| Đáo hạn | Cổ phiếu: không. CW: thanh toán tiền ở ngày đáo hạn | Mọi hợp đồng đáo hạn thứ Năm tuần thứ ba của tháng |
| Giờ giao dịch | HOSE/HNX/UPCoM | Mở sớm hơn 15 phút (ATO 8:45) |
| NAV | Tiền + Σ khối lượng × giá + chứng khoán chờ về | Tiền (đã MTM đến hôm qua) + lãi/lỗ trong ngày chưa chốt |

**Ví dụ để cảm nhận sự khác biệt** — cùng 130 triệu đồng:
- Cơ sở: mua 2.000 cổ phiếu FPT giá 65.000 đ. FPT giảm 10% → lỗ 13 triệu (10%).
- Phái sinh: mua (long) 1 HĐ VN30F1M ở 1.300 điểm; giá trị danh nghĩa 130 triệu, chỉ cần ký quỹ ~22 triệu. VN30 giảm 10% (130 điểm) → lỗ 13 triệu = **~59% số ký quỹ**. Nếu tài khoản chỉ có đúng số tiền ký quỹ đó, tỷ lệ sử dụng ký quỹ sẽ vượt 80% (cảnh báo) rồi 90% (hệ thống tự đóng vị thế) trước khi giá giảm hết 10%.

**Các quyết định nghiệp vụ nhỏ đi kèm (✅ chốt, đã kiểm tra không mâu thuẫn spec):**
- Tiền bán chứng khoán cơ sở **dùng được để mua ngay** trong phiên (như "ứng trước tự động" ở đa số CTCK, không tính phí ứng trước). Tiền ảo không rút được nên không cần mô phỏng tiền chờ về.
- Phái sinh: lãi/lỗ của phần vị thế **đóng trong ngày** được ghi vào tiền ngay lúc khớp; phần còn mở được MTM cuối ngày. Tổng tiền cuối ngày giống hệt cách "chỉ MTM cuối ngày", nhưng số dư trong phiên dễ hiểu hơn.
- Phái sinh: nếu NAV ≤ 0 (gap giá mạnh), tài khoản chuyển `frozen` — chỉ còn nút reset.

### 1.2 Về kỹ thuật: một khung chung, hai "chính sách"

Hai loại tài khoản **dùng chung** toàn bộ đường ống: bảng `paper_accounts`, `orders`, `fills`, sổ cái, API đặt/hủy lệnh, matcher, thông báo. Khác biệt được gói trong một interface `AccountPolicy` với hai cài đặt (mẫu Strategy — thêm loại tài khoản mới không phải sửa code cũ):

```ts
interface AccountPolicy {
  readonly kind: 'base' | 'derivatives';
  allowsInstrument(instrument: InstrumentKind): boolean;
  checkOrder(order: OrderDraft, state: AccountState, rules: RuleSet): CheckResult;     // tiền/CP khả dụng vs ký quỹ
  holdsFor(order: AcceptedOrder, rules: RuleSet): Posting[];                            // phong tỏa khi đặt lệnh
  postingsForFill(fill: Fill, state: AccountState, rules: RuleSet): Posting[];          // bút toán khi khớp
  endOfDay(state: AccountState, prices: SettlementPrices, rules: RuleSet): Posting[];   // T+2 về / MTM
  riskCheck(state: AccountState, prices: LivePrices, rules: RuleSet): RiskAction[];     // phái sinh: cảnh báo, đóng bắt buộc; cơ sở: []
}
```

Tất cả là **hàm thuần** trong `packages/trading-core` → test bằng bảng, không cần DB.

| Thành phần | `BasePolicy` | `DerivativesPolicy` |
|---|---|---|
| Ngăn (bucket) sổ cái | `cash.available`, `cash.held`, `sec.available`, `sec.held`, `sec.pending(available_on)` | `cash`, `fut.position` (khối lượng có dấu) |
| Bảng vị thế (projection) | `positions(account, symbol, qty_total, qty_sellable, avg_cost)` | `futures_positions(account, contract, net_qty, avg_price, last_settle_price)` |
| Ký quỹ | Không | **Tính ra, không ghi sổ:** `Σ |net_qty| × giá × 100.000 × IM%` |
| Job cuối ngày | `sec.pending` đến hạn → `sec.available`; quyền cổ tức; đáo hạn CW | MTM; đáo hạn hợp đồng |
| Trong phiên | — | `riskCheck` sau mỗi nến 1m của hợp đồng |

---

## 2. Bố cục runtime: ai chạy cái gì

```mermaid
flowchart LR
  subgraph PY[Python - data plane]
    ING[ingestor]
    ARC[archiver]
    PROC[processor<br/>tick→bar, quote,<br/>cảnh báo 1m/giá]
    BAT[batch - Dagster<br/>EOD, dbt, chỉ báo,<br/>screener, NAV, xếp hạng,<br/>cảnh báo 1D]
    BT[backtest worker]
  end
  subgraph TS[TypeScript - app plane]
    API[api<br/>REST + WS + auth<br/>validate & đặt lệnh]
    WRK[worker<br/>matcher · risk phái sinh ·<br/>notifier · EOD giao dịch]
    WEB[web SPA]
  end
  RD[(Valkey)]
  PG[(Postgres + Timescale)]
  ING --> RD --> ARC
  RD --> PROC --> RD
  PROC --> PG
  RD --> WRK
  API <--> RD
  API <--> PG
  WRK <--> PG
  BAT <--> PG
  BAT -- HTTP nội bộ: chạy job EOD giao dịch --> WRK
  BT <--> PG
  WEB <--> API
```

| Process | Ngôn ngữ | Trách nhiệm | Trạng thái | Scale |
|---|---|---|---|---|
| `api` | TS | REST, WebSocket gateway, auth, validate + ghi lệnh, CRUD (watchlist, alert, screen, backtest request), screener query | Không trạng thái | N replica |
| `worker` | TS | **matcher** (khớp lệnh), **risk** phái sinh, **notifier** (fan-out + 4 kênh, bot Telegram), job EOD giao dịch (T+2, MTM, cổ tức, đáo hạn) | Lệnh mở trong RAM, nạp lại từ DB khi khởi động | 1 instance (vai trò bật bằng `WORKER_ROLES`) |
| `ingestor` | Py | DNSE/SSI/replay → `md:ticks`, failover | Kết nối nguồn | 1 |
| `archiver` | Py | `md:ticks` → Parquet bronze | Buffer | 1 |
| `processor` | Py | tick → bar 1m + `quote:*`; chỉ báo tăng dần; cảnh báo khung 1m và cảnh báo giá | Chỉ báo trong RAM | 1 (sau: partition theo mã) |
| `batch` | Py | Dagster: mọi job theo lịch + DAG cuối ngày | — | 1 |
| `backtest` | Py | Lấy việc từ `backtest_runs`, chạy, ghi kết quả | — | 1 (tăng nếu cần) |

**Vì sao matcher nằm ở TypeScript (✅ Q1):** luật giao dịch (bước giá, biên độ, lô, phí, ký quỹ, T+2) cần ở **ba nơi phía TS**: form đặt lệnh (ước tính phí, báo lỗi ngay khi gõ), API (validate), và matcher. Đặt matcher ở TS → luật viết **một lần** trong `packages/trading-core`. Nếu matcher ở Python (như bản architecture v0.1) thì luật bị viết hai lần và phải giữ đồng bộ bằng golden test. Backtest (Python) chỉ cần một tập con nhỏ (lô, phí, thuế, T+2, biên độ) — viết lại bằng Python, kiểm tra bằng golden fixtures chung.

**Vì sao `worker` gộp matcher + notifier:** cả hai nhẹ, cùng đọc Redis/Postgres, cùng dùng domain TS; gộp tiết kiệm ~150 MB RAM. Code tách module, bật/tắt theo `WORKER_ROLES=matcher,notifier,eod` → tách process chỉ là đổi biến môi trường.

---

## 3. Quyết định xuyên suốt (áp dụng cho mọi chức năng)

| ID | Quyết định | Phương án bị loại | Lý do |
|---|---|---|---|
| TD-01 ✅ | **Contracts:** Zod trong `packages/contracts` là nguồn sự thật cho message Redis, frame WS, DSL điều kiện, DSL lọc, payload thông báo. Script `contracts:gen` xuất JSON Schema (`z.toJSONSchema`) → `datamodel-code-generator` sinh pydantic vào `data/gemtrade_data/contracts/_generated.py`. CI chạy `contracts:check` (sinh lại, `git diff --exit-code`). | Viết tay hai phía; protobuf | Một nguồn, hai ngôn ngữ; JSON đủ nhanh ở quy mô này |
| TD-02 ✅ | **Truy cập DB phía TS:** Kysely + `kysely-codegen` (sinh type từ DB sau migrate). **Python:** psycopg 3 + SQL thuần. | Prisma, Drizzle (đều muốn sở hữu schema) | dbmate đã là chủ schema; query builder có type là đủ |
| TD-03 ✅ | **Tiền và giá:** số nguyên. TS dùng `number` cho VND (an toàn tới 9×10¹⁵), có hàm `assertSafeInt`; `bigint` của Postgres được parse thành `number` có kiểm tra. Giá = số nguyên × 10^-`price_scale`. Mọi phép chia (phí, ký quỹ; giá điều chỉnh do nguồn cấp sẵn, ta không tự tính hệ số) **làm tròn tại một chỗ** với quy tắc ghi trong rule set (mặc định: phí/thuế làm tròn lên tới đồng). | `float`, `decimal.js` mọi nơi | Đúng tuyệt đối, đơn giản; quy tắc làm tròn có golden test |
| TD-04 ✅ | **Thời gian:** cột `timestamptz` (UTC) + `trading_date date` (giờ VN). Interface `MarketClock { now(): Date; tradingDate(): string; session(): SessionPhase }` có 2 cài đặt: `LiveClock` (đồng hồ hệ thống, giờ `Asia/Ho_Chi_Minh`) và `ReplayClock` (thời gian lấy từ `sys:session` do replay phát ra). Hàm nghiệp vụ nhận `now` qua tham số. | Gọi `Date.now()` rải rác | Replay ×10/×60 và test cho kết quả giống hệt giờ thật |
| TD-05 ✅ | **Luật thị trường:** bảng `market_rule_sets(id, scope, effective_from, params jsonb)`; `scope` ∈ `HOSE`, `HNX`, `UPCOM`, `CW`, `VN30F`, `FEES`. `params` được validate bằng Zod schema `RuleSetParams`. Seed từ `seed.json`; admin sửa = **thêm** bản mới có ngày hiệu lực tương lai (không sửa bản cũ, không hồi tố). Process nạp khi khởi động và khi nhận `PUBLISH rules:changed`. | Hằng số trong code; file JSON thuần | Admin chỉnh được (F-19), có lịch sử, cả hai ngôn ngữ đọc được |
| TD-06 ✅ | **Đồng thời trên một tài khoản:** mọi transaction thay đổi tiền/chứng khoán bắt đầu bằng `SELECT … FROM paper_accounts WHERE id = $1 FOR UPDATE`. | Optimistic version; actor trong RAM | API, matcher, job EOD cùng ghi vào một tài khoản — khóa dòng là cách đơn giản và đúng nhất; vài trăm user không có tranh chấp đáng kể |
| TD-07 ✅ | **Idempotency:** mỗi tác động có khóa duy nhất trong DB (xem §0). Consumer luôn "insert … on conflict do nothing" rồi mới tạo hệ quả trong **cùng transaction**. | Dedupe trong RAM | Khởi động lại / replay không bao giờ tạo trùng |
| TD-08 ✅ | **Hàng đợi việc:** bảng Postgres + `FOR UPDATE SKIP LOCKED` cho mọi việc nền (thông báo, backtest). Không thêm broker. | pg-boss, BullMQ, RabbitMQ | Ít phụ thuộc; mỗi bảng việc có schema rõ ràng |
| TD-09 ✅ | **API:** Fastify 5 + `fastify-type-provider-zod`; OpenAPI tự sinh (`@fastify/swagger`); lỗi theo RFC 9457 `application/problem+json` với `code` ổn định (vd. `ORDER_PRICE_OUT_OF_BAND`); phân trang bằng cursor. Prefix `/api/v1`. | tRPC, GraphQL | REST dễ cache qua Cloudflare và dễ trình bày; tRPC khó dùng cho bot Telegram/WS |
| TD-10 ✅ | **Cùng origin:** Caddy phục vụ cả SPA (file tĩnh) và `/api`, `/ws` trên một domain; Cloudflare proxy + cache asset. | SPA trên Cloudflare Pages, API domain khác | Cookie phiên đơn giản (không CORS, không `SameSite=None`), WS dùng cookie luôn |
| TD-11 ✅ | **Điều phối job:** Dagster OSS từ P1 (P0 dùng CLI + cron). DAG cuối ngày gọi job TS qua HTTP nội bộ (`POST /internal/jobs/{name}`, chỉ lắng nghe trong mạng Docker, có token). | APScheduler; mỗi ngôn ngữ một scheduler | Một DAG thấy được toàn bộ phụ thuộc EOD; điểm cộng DE. Chạy trên laptop khi dev, VPS 8 GB khi deploy (✅ Q3) |
| TD-12 ✅ | **Log/metric:** `pino` (TS), `structlog` (Py), JSON, có `trace_id`; metric Prometheus (`prom-client`, `prometheus_client`). | — | Như architecture §11 |
| TD-13 ✅ | **Kiểm thử:** Vitest + fast-check (TS), pytest + Hypothesis (Py), Playwright (E2E). Golden fixtures trong `packages/contracts/fixtures/{indicators,rules,metrics,matching}/`. Test DB thật bằng Postgres trong Docker (CI dùng service container), không mock SQL. | Mock repository | Lỗi hay nằm ở SQL và ràng buộc DB |

---

## 4. Thiết kế từng chức năng

### 4.1 F-01 Tài khoản & xác thực

| Hạng mục | Lựa chọn ✅ | Ghi chú |
|---|---|---|
| Thư viện | **Tự viết** (~400 dòng) trong `apps/api/src/modules/auth` | better-auth/Lucia muốn sở hữu schema; yêu cầu ở đây nhỏ |
| Băm mật khẩu | Argon2id qua `@node-rs/argon2` (m=19 MiB, t=2, p=1) | Danh sách 10.000 mật khẩu phổ biến đóng gói sẵn (BR-01) |
| Phiên | Token ngẫu nhiên 32 byte trong cookie `gt_session` (`HttpOnly; Secure; SameSite=Lax`); DB lưu `sha256(token)` trong `sessions(id, user_id, created_at, last_seen_at, user_agent, ip)`; hết hạn trượt 30 ngày (BR-04) | Lộ DB không lộ phiên đang dùng |
| CSRF | `SameSite=Lax` + kiểm tra header `Origin` trên mọi request ghi | Không cần token riêng vì cùng origin |
| Xác thực email, quên mật khẩu | Bảng `auth_tokens(hash, user_id, purpose, expires_at, used_at)` — dùng 1 lần | Link 24 giờ / 1 giờ |
| Khóa đăng nhập | Bộ đếm Redis `login_fail:{email}:{ip}` TTL 15 phút (BR-03) | |
| WebSocket | Upgrade đọc cùng cookie; phiên hợp lệ mới được sub `user:{id}` | |
| Xóa tài khoản | Đặt `deleted_at`, đăng xuất mọi nơi; job hằng ngày xóa cứng sau 7 ngày; kết quả thi đấu đã kết thúc giữ lại với nickname "Người dùng đã xóa" (BR-05) | |
| Vai trò | Cột `users.role` ∈ `user`, `admin`; guard `requireRole('admin')` | |

### 4.2 F-02, F-03, F-07 Bảng giá, trang mã, watchlist

- **Truyền tải:** theo architecture §5.7 (không lặp lại). Thêm kênh nhóm `grp:{code}` không cần thiết: client sub từng mã, server giới hạn 200 kênh/kết nối là đủ cho bảng VN30 hoặc một watchlist.
- **Bảng giá ban đầu:** `GET /api/v1/quotes?group=VN30|HOSE|CW|FUT|watchlist:{id}` trả snapshot từ `quote:*` → client sub `q:{sym}` cho các mã đang **hiển thị** (bảng giá ảo hóa, chỉ sub các dòng trong khung nhìn + đệm 20 dòng) → ~60 kênh thay vì 400.
- **Danh mục nhóm** (VN30, ngành, CW theo mã cơ sở): bảng `instrument_groups(code, symbol)` cập nhật bởi batch.
- **Frontend hiệu năng:** dữ liệu realtime **không** đi qua React state toàn cục. Một store ngoài (`marketStore`, đọc bằng `useSyncExternalStore`) giữ quote theo mã; mỗi ô chỉ re-render khi mã của nó đổi. Hiệu ứng nháy màu bằng CSS class + `requestAnimationFrame`.
- **Trang mã CW/HĐTL:** thông tin tĩnh từ `cw_details` / `future_details`; ITM/OTM và basis tính ở client từ quote mã cơ sở / VN30.
- **Watchlist:** `watchlists(id, user_id, name, version)`, `watchlist_items(watchlist_id, symbol, position)`. Ghi: `PUT /watchlists/{id}` với `If-Match: version` → 412 khi xung đột (BR-11); sau commit publish `user:{id}` `{evt:"watchlist_changed", id, version}` → tab khác tải lại.

### 4.3 F-04, F-05, F-06 Lịch sử & chỉ báo

| Vấn đề | Lựa chọn ✅ |
|---|---|
| Khung 5m/15m/1h | Continuous aggregate từ `ohlcv_1m`; 1W/1M từ `ohlcv_1d` |
| Giá điều chỉnh | DNSE trả sẵn giá điều chỉnh cho 1D/1W/1M. `refresh-daily` phát hiện điều chỉnh lại bằng so sánh chính xác (`close` các ngày trước ngày chạy) và tải lại toàn bộ lịch sử mã đó; không dùng dbt `ohlcv_1d_adjusted`. Giá gốc ngày chạy lưu một lần trong `ohlcv_1d_raw` (chỉ khi chạy sau 15:30). Khung trong ngày vẫn là giá gốc. Trong phiên, giá tham chiếu từ stream (P2) cho hệ số tạm thời (architecture §5.5) |
| Chuỗi liên tục `VN30F1M` | View `futures_continuous_1d` / `_1m`: với mỗi ngày chọn hợp đồng gần nhất chưa qua ngày giao dịch cuối (BR-22); không điều chỉnh chênh lệch khi chuyển kỳ |
| Chỉ báo trên biểu đồ | Client tính bằng `packages/indicators-ts` từ nến đã tải; client tự tải thêm `3n` nến trước khung nhìn để khởi động và ẩn phần warm-up (BR-25) |
| Chỉ báo cho screener/cảnh báo/backtest | Python: batch (polars) cho 1D vào `indicators_daily`; tăng dần O(1) trong `processor` cho 1m |
| Đảm bảo BR-24 (cùng giá trị) | Golden vectors cho **8 chỉ báo** × vài bộ tham số; TS và Python cùng đọc; sai số ≤ 1e-6 |
| Định nghĩa dùng chung | Catalog chỉ báo `packages/contracts/src/indicators.ts`: id, tham số, khoảng cho phép, số đầu ra, warm-up → sinh form UI, validate DSL, Python đọc qua JSON Schema |
| Khởi động lại `processor` | **Không snapshot state chỉ báo.** Khi khởi động, đọc ~600 nến 1m gần nhất mỗi mã từ `ohlcv_1m` để tính lại (~1 triệu dòng, vài giây) | 

Snapshot state (như architecture v0.1) bị loại vì phải giữ đồng bộ thêm một bảng; tính lại từ nến đủ nhanh ở quy mô VN.

### 4.4 F-08, F-09, F-10 Giao dịch giả lập

#### Luồng đặt lệnh

```mermaid
sequenceDiagram
  participant W as web
  participant A as api
  participant P as Postgres
  participant R as Valkey
  participant M as worker/matcher
  W->>A: POST /accounts/{id}/orders {client_order_id, ...}
  A->>R: quote:{sym}, phiên hiện tại
  A->>A: trading-core.checkOrder (policy + rule set)
  A->>P: BEGIN; khóa account; insert order; postings phong tỏa; COMMIT
  A-->>W: 201 order (hoặc 422 problem+json kèm code)
  A->>R: PUBLISH trade:orders {order_id}
  R->>M: nạp lệnh vào sổ lệnh RAM
  Note over M: lệnh thị trường khớp ngay;<br/>LO chờ nến 1m
```

#### Matcher (✅, nhịp khớp theo nến 1 phút — Q2)

- **Đầu vào:** consumer group `matcher` trên stream `md:bars:1m` (nến 1m đã đóng, có OHLCV) và pub/sub `trade:orders`, `sys:session`.
- **Sổ lệnh trong RAM:** `Map<symbol, OpenOrder[]>`; khởi động hoặc mất kết nối Redis → nạp lại toàn bộ lệnh mở từ DB (pub/sub có thể mất tin, DB là nguồn sự thật).
- **Đủ điều kiện khớp:** lệnh chỉ được xét với nến có `bar_ts ≥` phút kế tiếp sau `placed_at` (đặt lúc 10:03:30 → bắt đầu xét từ nến 10:04). Chặn việc "khớp bằng giá thấp nhất đã xảy ra trước khi đặt lệnh".
- **LO:** mua khớp nếu `bar.low ≤ limit`, bán nếu `bar.high ≥ limit`; giá khớp = giá đặt (BR-40). Khối lượng = min(còn lại, làm tròn xuống theo lô(10% × `bar.volume`)) (BR-43). Giới hạn 10% tính **riêng cho từng lệnh** (mỗi người dùng là một mô phỏng độc lập).
- **Lệnh thị trường:** khớp ngay khi nhận `trade:orders`, giá = `quote.last` ± 0,1% (kẹp trần/sàn), khối lượng tối đa 10% khối lượng nến 1m gần nhất; phần còn lại khớp ở các nến sau tại `bar.close` ± 0,1%.
- **ATO/ATC:** khớp toàn bộ khi nhận sự kiện giá mở/đóng cửa chính thức trong `sys:session`.
- **Ghi kết quả:** mỗi lần khớp một transaction: khóa account → `insert fills … on conflict (order_id, bar_ts) do nothing` → nếu chèn được thì ghi bút toán, cập nhật order/vị thế, ghi `notifications` → COMMIT → publish `user:{id}` `order_filled`.
- **Hết phiên:** sự kiện đóng cửa → mọi lệnh ngày còn mở chuyển `expired`, giải tỏa.
- **Rủi ro phái sinh:** sau mỗi nến 1m của một hợp đồng, chạy `DerivativesPolicy.riskCheck` cho các tài khoản có vị thế ở hợp đồng đó; ≥ 80% → thông báo (tối đa 1 lần/30 phút/tài khoản); ≥ 90% → sinh lệnh thị trường `origin = 'liquidation'` đóng dần vị thế lỗ nhất tới khi < 80% (BR-54).
- **Hiệu năng:** 1.600 nến/phút × vài nghìn lệnh mở → < 1% CPU.

#### Sổ cái (✅)

Bút toán kép đơn giản:

```sql
ledger_journals(id, account_id, kind, ref_type, ref_id, trading_date, occurred_at,
                idempotency_key UNIQUE)
ledger_postings(journal_id, account_id, bucket, unit, amount bigint, available_on date NULL)
-- unit = 'VND' hoặc mã chứng khoán/hợp đồng
-- account_id = 0: tài khoản hệ thống (bucket: sys.capital, sys.market, sys.fees, sys.tax, sys.mtm, sys.corporate)
```

- **Bất biến:** với mỗi journal, `Σ amount` theo từng `unit` = 0 (tiền ra khỏi người dùng thì vào `sys.market`…). Kiểm tra bằng property test (fast-check) và một constraint trigger khi commit.
- **Projection** (`balances`, `positions`, `futures_positions`) cập nhật **trong cùng transaction** với journal → đọc nhanh, không phải cộng lại sổ. Job đêm đối chiếu projection với tổng sổ cái; lệch là lỗi P1.
- **Reset tài khoản** (BR-31): đóng tài khoản cũ (`status = closed`), tạo tài khoản mới `period_no + 1`. Không xóa gì.
- **Ví dụ bút toán khớp mua 100 FPT giá 65.000:**

| bucket | unit | amount |
|---|---|---|
| user `cash.held` | VND | −6.509.750 (giải tỏa đúng phần đã phong tỏa khi đặt lệnh) |
| sys `sys.market` | VND | +6.500.000 |
| sys `sys.fees` | VND | +9.750 |
| user `sec.pending` (available_on = T+2) | FPT | +100 |
| sys `sys.market` | FPT | −100 |

#### Job cuối ngày giao dịch (TS, gọi từ DAG Dagster)

| Job | Việc |
|---|---|
| `settle-t2` | Đầu ngày: `sec.pending` có `available_on ≤ hôm nay` → `sec.available` |
| `apply-corporate-actions` | Ngày GDKHQ: cổ tức tiền (ghi nhận, trả vào ngày thanh toán), cổ tức cổ phiếu/thưởng → `sec.pending` (BR-47, 48) |
| `mark-to-market` | Sau khi có giá đóng cửa HĐTL: MTM mọi `futures_positions` (BR-53) |
| `expire-instruments` | Đáo hạn CW (BR-49) và HĐTL (BR-55): tất toán bằng tiền, đóng vị thế |

### 4.5 F-11 Cảnh báo

| Hạng mục | Lựa chọn ✅ |
|---|---|
| DSL | `Condition = { all: Clause[1..3] }`, `Clause = { left: Operand, op, right: Operand }`, `Operand = price | volume | {ind, params, output} | const`; `op ∈ > < >= <= crosses_above crosses_below`. Zod trong contracts; cùng DSL dùng cho backtest |
| Khung 1m | `processor` đánh giá khi nến 1m đóng; alert index theo mã trong RAM |
| Khung 1D | Asset Dagster `alerts_1d` chạy sau `indicators_daily`: đánh giá **vector hóa** bằng polars trên toàn bộ alert 1D (không cần stream) |
| Cảnh báo giá đơn | `processor` theo từng tick; mỗi mã giữ hai danh sách ngưỡng đã sắp xếp (≥ và ≤) → kiểm tra O(log n) |
| Chống trùng (BR-65) | `alert_events UNIQUE(alert_id, bar_ts)` (cảnh báo giá đơn dùng `bar_ts` = phút chứa tick); insert event + `notifications` trong một transaction |
| Đồng bộ CRUD | API ghi DB → `PUBLISH alerts:changed {id}` → processor nạp lại alert đó; khởi động nạp toàn bộ |
| Hạn mức | Kiểm tra trong API (50 alert, BR-60); hết hạn 90 ngày do job hằng ngày |

### 4.6 F-12, F-13 Thông báo

**Mô hình hai bảng (✅):**

```sql
notifications(id, user_id, type, payload jsonb, created_at, read_at)     -- in-app, nguồn sự thật, giữ 30 ngày
notification_deliveries(id, notification_id, channel, status, attempts,
                        scheduled_at, sent_at, error)                     -- hàng đợi gửi theo kênh
```

- **Producer** (processor, matcher, job) chỉ ghi `notifications` trong transaction nghiệp vụ của mình — không cần biết người dùng bật kênh nào.
- **Notifier** (trong `worker`) lấy notification mới (SKIP LOCKED) → áp tùy chọn kênh theo loại (BR-70), giờ yên lặng (BR-71: đặt `scheduled_at = 07:00`), giới hạn 20 email/ngày (BR-73) → tạo `notification_deliveries` → publish `user:{id}` cho in-app.
- **Gom nhóm email (BR-72):** delivery email được lên lịch trễ 60 giây; khi đến hạn, nếu người đó có > 3 delivery email đang chờ trong 5 phút → gửi một email tổng hợp, đánh dấu tất cả `sent`.
- **Retry (BR-74):** backoff 1, 2, 5, 15, 30 phút → `dead`. Lỗi "bị chặn / subscription hết hạn" → xóa kênh của người dùng.

| Kênh | Thư viện / cách làm ✅ |
|---|---|
| Email | Interface `EmailSender`; `ResendSender` (prod), `SmtpSender` (dev, Mailpit trong Docker để xem mail local). Template bằng `react-email` (cùng stack React) |
| Telegram | `grammY`; dev dùng long polling, prod dùng webhook qua Caddy (`/hooks/telegram/{secret}`). Liên kết: `telegram_links(code, user_id, expires_at)` 10 phút → bot nhận `/start <code>` → lưu `chat_id` |
| Web Push | Thư viện `web-push`, khóa VAPID trong env; `push_subscriptions(user_id, endpoint, keys, created_at)`; service worker `sw.js` tự viết trong `apps/web/public` |
| In-app | WS `user:{id}` `evt notification` + `GET /notifications` (REST là nguồn sự thật, ADR-12) |

### 4.7 F-14, F-15 Screener

| Hạng mục | Lựa chọn ✅ |
|---|---|
| Dữ liệu | Gold `screener_snapshot` (1 dòng/mã, do dbt dựng sau EOD): chỉ số BCTC + tín hiệu kỹ thuật 1D |
| Trường phụ thuộc giá (BR-81) | **Tính lúc query**, không có job refresh mỗi phút: `processor` upsert `latest_prices(symbol, price, ts)` mỗi khi nến 1m đóng; query join snapshot với `latest_prices` và tính vốn hóa/P/E/P/B trên ~1.600 dòng (vài ms) |
| DSL → SQL | Package TS dùng chung `packages/screener` (`@gemtrade/screener`), để `api` và job `screen-diff` cùng dùng (app không được import app khác). Catalog trường `packages/screener/src/fields.ts`: id, biểu thức SQL, kiểu, đơn vị, áp dụng cho loại DN nào (BR-82). Chỉ id trong catalog được chấp nhận; giá trị luôn là tham số bind |
| Lịch sử snapshot | `screener_snapshot_history` (partition theo ngày) — phục vụ "mã mới vào/ra" (BR-84) và vũ trụ backtest theo ngày |
| Theo dõi bộ lọc | Job TS `screen-diff` trong DAG EOD (dùng chung trình biên dịch DSL): chạy mọi `saved_screens` có `notify_on_change` trên snapshot hôm nay và hôm trước → ghi `notifications` |
| Xuất CSV | Stream từ API, chỉ cho người dùng đã đăng nhập và xác thực email; ô chữ bắt đầu bằng `= + - @` tab/CR được thêm `'` để chặn công thức (CSV injection) |

### 4.8 F-16 Dashboard & hiệu suất

- `portfolio_nav_daily(account_id, date, cash, market_value, nav, net_flow, twr_index)` do asset Dagster `portfolio_nav` ghi sau EOD giao dịch (SQL thuần trên projection + giá đóng cửa).
- **Chỉ số BR-90** (TWR, max drawdown, volatility, Sharpe, beta, alpha): hàm thuần `packages/trading-core/src/metrics.ts`, API tính lúc request từ chuỗi NAV (≤ vài nghìn điểm). Python (backtest) có bản tương ứng; cả hai test trên `fixtures/metrics/`.
- `benchmark_daily` cho VN-Index, VN30, HNX-Index từ `ohlcv_1d`.
- **Chuẩn bị cho F-31 (§4.12):** `portfolio_nav_daily` có cột `currency` (VN = `VND`); benchmark là tham số (mã chỉ số) chứ không cố định VN-Index; `metrics.ts` không giả định đơn vị tiền.
- NAV trong phiên: client tính từ vị thế + quote WS (không tốn server).
- Bố cục widget: `react-grid-layout`, lưu `user_settings.dashboard_layout` (jsonb).

### 4.9 F-17 Backtest

| Hạng mục | Lựa chọn ✅ |
|---|---|
| Hàng đợi | `backtest_runs(id, user_id, spec jsonb, status queued/running/done/failed, created_at, started_at, finished_at, error)`; API kiểm tra 10 lần/ngày (BR-105); worker Python lấy việc bằng SKIP LOCKED; timeout 120 giây |
| Dữ liệu | DuckDB đọc Parquet `ohlcv_1d` (đã điều chỉnh bởi nguồn; asset Dagster xuất mỗi đêm lên R2/local) — đúng tinh thần "phân tích nặng không chạm Postgres" |
| Engine | Hai bước: (1) tính chỉ báo + tín hiệu **vector hóa** bằng polars cho cả vũ trụ; (2) **vòng lặp sự kiện theo ngày** để áp đúng T+2, lô, phí, thuế, biên độ, giới hạn số vị thế. ≤ 100 mã × 2.500 phiên = 250k bước → vài giây |
| Chống nhìn trước (BR-100) | Tín hiệu ngày t chỉ được thực thi ở `open[t+1]`; test bắt buộc: chiến lược "mua nếu ngày mai tăng" phải **không** có lợi thế |
| Vũ trụ "theo bộ lọc tại ngày bắt đầu" | Dùng `screener_snapshot_history` nếu có ngày đó; nếu chưa có (trước khi hệ thống chạy) → dùng thành phần hiện tại và hiện cảnh báo "có thiên lệch sống sót" |
| Kết quả | `backtest_results(run_id, equity jsonb, trades jsonb, metrics jsonb)`; giữ 20 bản/người (BR-104); xong → `notifications` |

### 4.10 F-18 Thi đấu

- `seasons(id, name, market, starts_on, ends_on, account_kind, initial_cash, rules jsonb, status)` — `market` mặc định `'vn'`; mùa VN dùng `base`/`derivatives`, mùa ở thị trường khác dùng `international` (BR-199), NAV và bảng xếp hạng chạy sau giờ đóng cửa của `market`; `season_entries(season_id, user_id, account_id, status, disqualified_reason)`.
- Đăng ký → tạo `paper_accounts` với `purpose = 'competition'`, `season_id`; dùng lại toàn bộ đường ống giao dịch.
- Asset Dagster `season_standings` sau `portfolio_nav`: tính TWR, max drawdown, số lệnh khớp, số mã → `season_standings(season_id, date, user_id, rank, …)` (BR-93, 94).
- API công khai `GET /seasons/{id}/standings` cache 5 phút qua Cloudflare; ẩn vị thế khi mùa đang chạy.

### 4.11 F-19 Quản trị

- Cùng SPA, route `/admin/*` tải lười (lazy), guard role.
- Trang job: đọc `job_runs` + link sang Dagster UI (bảo vệ bằng Caddy basic auth).
- Luật thị trường: form sinh từ Zod schema `RuleSetParams`; lưu = thêm bản ghi mới có `effective_from` > hôm nay.
- Chuyển nguồn realtime thủ công: `PUBLISH sys:ingestor {cmd:"switch", source}`.

### 4.12 F-31 Thị trường quốc tế: ảnh hưởng tới code hiện có

Nghiệp vụ: `business-spec.md` §18. Mã quốc tế giữ `instruments.symbol` làm khóa, có hậu tố sàn (`AAPL.US`, `SAP.DE`, `VOD.L`, `MC.PA`, `7203.T`), nên **không migration lại dữ liệu VN**. Tuy vậy, nhiều chỗ đang ngầm giả định chỉ có thị trường VN. Kiểm kê ngày 2026-12-06 (đường dẫn đã grep):

**Hỏng ngay khi có mã quốc tế — phải sửa trong P9.1a, trước khi seed mã quốc tế đầu tiên:**

| Chỗ | Vấn đề | Cách sửa |
|---|---|---|
| `packages/contracts/src/ws.ts` (`CHANNEL_PATTERN`) | Kênh `q:`/`bar:` chỉ nhận `[A-Z0-9:]`, không có `.` → không subscribe được `q:AAPL.US` | Cho phép `.` và `-` trong mã |
| `db/migrations/20270118000003_ledger.sql` (CHECK `cash.%` ⇒ `unit = 'VND'`) và `20270201000002_ledger_s6.sql` | Sổ cái từ chối tiền USD/EUR/GBP/JPY | Migration nới CHECK: `cash.%` nhận `VND` với tài khoản VN, `USD/EUR/GBP/JPY` với tài khoản `international` (trigger theo loại tài khoản, như `20270201000006_ledger_postings_kind_guard.sql`) |
| `packages/trading-core/src/ledger.ts` (`CASH_UNIT = "VND"`) | Hằng số dùng trong `base-policy`, `derivatives-policy`, `corporate-actions`, `warrant-expiry`, `trading-store/reconcile` | Đơn vị tiền thành tham số của policy/tài khoản; policy VN truyền `VND`, hành vi không đổi |
| `paper_accounts.kind` (`20270118000002_paper_trading.sql`) | Chỉ `system/base/derivatives` | Thêm `international` |
| `trading_calendar` (khóa `date`) | Một lịch duy nhất | Thêm `market`, khóa `(market, date)`; mọi truy vấn hiện có lọc `market = 'vn'`: `trading-store/src/calendar.ts`, `realtime/session_hours.py`, `db/repo.py`, `orchestration/assets.py`, `orchestration/checks.py`, `jobs/entrypoints.py`, `jobs/corporate_actions_postcheck.py`, `jobs/futures_daily_bars.py` |
| **Job dữ liệu VN** đọc toàn bộ `instruments`: `db/repo.py`, `realtime/universe.py`, `realtime/reference_prices.py`, `jobs/corporate_actions_sync.py`, `jobs/financials_sync.py`, `jobs/alerts_daily.py`, `jobs/futures_daily_bars.py`, `jobs/derivatives_catalog.py` | Sẽ gọi DNSE/SSI, đăng ký realtime, tính cảnh báo/BCTC cho mã quốc tế | Lọc `market = 'vn'`. **Rủi ro cao nhất**: mỗi job cần test "có mã quốc tế trong `instruments` thì job VN bỏ qua" |

**Mở rộng, hành vi VN giữ nguyên:**
- `instruments`: thêm `market`, `currency` (mặc định `vn`, `VND`); mở rộng CHECK `exchange`, `kind`.
- `SYMBOL_MAX_LENGTH` đang lặp ở `contracts/src/market.ts`, `market-data.ts`, `trading.ts`, `watchlist.ts`, `alerts.ts` (20 hoặc 24) → gom một hằng số. Mã Mỹ có dấu chấm (`BRK.B`) nên tách hậu tố sàn theo **dấu chấm cuối cùng**.
- Múi giờ cố định UTC+7: `trading-core/src/auction.ts`, `apps/web/src/chart/chart-time.ts`, `pages/symbol/live-bucket.ts`, `trading/OrderBook.tsx`, `trading/ResetAccountDialog.tsx` → nhận múi giờ theo `market`; VN vẫn `Asia/Ho_Chi_Minh`.
- `apps/worker` matcher: thêm vòng khớp nến 15 phút (mã trễ) cạnh vòng `md:bars:1m`; luật VN BR-40…45 không đổi.
- Web: định dạng tiền và giá theo `currency`, nhãn sàn, trạng thái độ tươi (BR-174), bộ lọc `pages/board/board-filters.ts`, `api/src/market/quotes.ts` (nhóm theo sàn).

**Không đổi:** sổ cái kép và trigger cân, idempotency lệnh, thanh toán T+n, watchlist, route `/:symbol` (dấu chấm hợp lệ), bảng `ohlcv_*` và continuous aggregate (khóa `symbol`, bucket UTC), `indicators-ts`.

**Làm sẵn trong S9–S10 để khỏi làm lại:** P6.5 NAV/benchmark đa tiền tệ (§4.8), cột `seasons.market` (§4.10).

**Đã làm ở S15 (as-built 2026-12-14, chỉ thị trường Mỹ; chi tiết ở [`superpowers/archive/international-us.md`](superpowers/archive/international-us.md), ADR-30):**

- Bảng "hỏng ngay" đã sửa trong P9.1a trước khi seed mã Mỹ đầu tiên: `CHANNEL_PATTERN` nhận `.` và `-` (thêm kênh `bar15:`); trigger `ledger_assert_posting_unit` thay CHECK `cash.% ⇒ VND` (`20270607000005_ledger_currency_units.sql`); `CASH_UNIT` thành tham số policy (`basePolicy`/`derivativesPolicy` truyền `VND`, golden VN không đổi); `paper_accounts.kind` thêm `international`; `trading_calendar` khoá `(market, date)` kèm `opens_at`/`closes_at`; mọi job và truy vấn VN liệt kê ở trên lọc `market = 'vn'` (cùng `portfolio_nav`, `season_standings`, `volume_profile`, `foreign_flows`, `gold_parquet`, `news/store.py`, dbt macro `vn_instruments`), mỗi job có test trong `data/tests/test_vn_market_isolation.py`.
- Mục "mở rộng": `instruments.market`/`currency` (CHECK `vn|us`, `VND|USD`); một `SYMBOL_MAX_LENGTH = 24`, `splitMarketSymbol` tách ở dấu chấm cuối; múi giờ theo `market` qua `MARKET_TIME_ZONE` và `trading-core/src/time-zone.ts` (một số lời gọi biểu đồ mã VN còn mặc định `Asia/Ho_Chi_Minh`); matcher thêm group `matcher15` trên `md:bars:15m`; web định dạng tiền theo `currency`, nhãn sàn, nhãn độ tươi; `api/src/market/quotes.ts` nhận nhóm `US_UNIVERSE|US_REALTIME|NYSE|NASDAQ`. `pages/board/board-filters.ts` không đổi vì bảng giá chỉ liệt kê mã VN.
- Khác với dự kiến: ví quốc tế chiếu vào bảng mới `wallet_balances` thay vì `cash_balances`; nến 5 phút của mã trễ cũng bị từ chối (không chỉ 1 phút); độ tươi đi qua REST, không có trường WS; chia tách tính trên số lượng được hưởng trước GDKHQ.
- Thi đấu theo thị trường (P9.3, BR-199) đã làm: `docs/superpowers/archive/competition.md`. Ghi chú cũ lúc S15, chưa làm (P9.2, P9.3): XETRA, LSE (pence), Paris, TSE (lô 100, bước giá, biên độ, `BR-186`), ví EUR/GBP/JPY có sàn thật, thuế FTT/stamp duty, thi đấu theo thị trường (`BR-199`, cột `seasons.market` còn `CHECK IN ('vn')`).

---

## 5. Frontend

| Hạng mục | Lựa chọn ✅ | Phương án bị loại |
|---|---|---|
| Khung | React 19 + Vite + TypeScript, **SPA**; route công khai `/`, `/news`, `/market` (sau này `/blog`) được API chèn thẻ SEO và đoạn HTML tĩnh vào `index.html` (S12 R1, BR-159) | Next.js / SSR đầy đủ — đổi kiến trúc lớn; prerender lúc build — tin tức đổi 15 phút/lần nên HTML nhanh cũ |
| Router | TanStack Router (route có type, search params có type) | React Router |
| Dữ liệu server | TanStack Query; dữ liệu realtime đi qua `marketStore` riêng (§4.2) | Redux |
| UI | Tailwind CSS v4 + shadcn/ui (Radix) | MUI (nặng) |
| Form | react-hook-form + schema Zod **dùng chung từ `packages/contracts`** | — |
| Biểu đồ giá & hiệu suất | Lightweight Charts v5 (cả đường NAV vs chỉ số) | ECharts/Recharts cho chuỗi thời gian |
| Biểu đồ phân bổ | Thanh ngang bằng CSS/SVG tự vẽ | Thêm thư viện chart thứ hai |
| Bảng lớn | TanStack Table + TanStack Virtual | AG Grid |
| Test | Vitest + Testing Library; Playwright E2E | — |

---

## 6. Thay đổi mô hình dữ liệu so với architecture v0.1

```sql
-- Thay `symbols` (P0) bằng `instruments`
instruments(symbol PK, kind CHECK (kind IN ('stock','etf','cw','future','index')),
            exchange CHECK (exchange IN ('HOSE','HNX','UPCOM','INDEX')),   -- HĐTL giao dịch trên HNX
            name, price_scale smallint, industry_code, company_type,
            status CHECK (status IN ('listed','suspended','delisted','expired')),
            listed_on, delisted_on, updated_at)
cw_details(symbol PK REFERENCES instruments, underlying, issuer, exercise_price bigint,
           conversion_ratio numeric(12,4), maturity_date, last_trading_date)
future_details(symbol PK REFERENCES instruments, underlying_index, contract_month date,
               last_trading_date, multiplier int)
instrument_groups(code, symbol, PRIMARY KEY (code, symbol))
market_rule_sets(id, scope, effective_from, params jsonb, created_by, created_at)

-- Giao dịch
paper_accounts(id, user_id, kind ('base'|'derivatives'), purpose ('personal'|'competition'),
               season_id NULL, period_no, initial_cash bigint, status ('active'|'frozen'|'closed'))
orders(id, account_id, client_order_id, symbol, side, type ('LO'|'MKT'|'ATO'|'ATC'),
       qty, limit_price, filled_qty, status, origin ('user'|'liquidation'),
       placed_at, trading_date, reject_code, UNIQUE (account_id, client_order_id))
fills(id, order_id, bar_ts, qty, price, fee, tax, UNIQUE (order_id, bar_ts))
ledger_journals / ledger_postings   -- §4.4
balances / positions / futures_positions   -- projection

-- Thông báo, thi đấu, backtest: §4.6, §4.9, §4.10
```

**Ảnh hưởng tới plan P0:** migration `20261120000001_reference.sql` đổi `symbols` → `instruments` (thêm `etf`, `cw`, `future`, `exchange` không đổi), thêm `cw_details`, `future_details`. Code Python P0 đổi `SymbolInfo` → `InstrumentInfo` có `kind`. Danh mục CW/HĐTL được nạp trong P0 nếu DNSE có (`securityGroupId=EW` cho CW, `type=DERIVATIVE` cho HĐTL, xem §9 #1); nếu không, để P2 (spike nguồn).

---

## 7. Cấu trúc repo cập nhật

```
apps/
  web/            React SPA
  api/            Fastify: modules/{auth,market,watchlist,trading,alerts,screener,dashboard,backtest,seasons,admin}
  worker/         matcher, risk, notifier, eod-jobs, telegram-bot   (thay cho apps/notifier)
packages/
  contracts/      Zod schema + fixtures/ + market-rules/seed.json + script contracts:gen
  trading-core/   AccountPolicy, rule-set, phí/thuế, bước giá, phiên, metrics (hàm thuần)
  indicators-ts/  8 chỉ báo (batch + tăng dần)
  db/             Kysely client + type sinh từ DB
  eslint-config/
data/             Python (uv): adapters, ingestor, archiver, processor, batch (dagster), backtest, quality, dbt/
db/migrations/    dbmate
infra/            docker-compose.yml, Caddyfile, grafana/
```

Quy tắc phụ thuộc: `trading-core`, `indicators-ts` **không** import IO (không DB, không Redis) → test thuần. `apps/*` mới được nối IO. ESLint `import/no-restricted-paths` chặn vi phạm.

---

## 8. Quy trình làm một chức năng (definition of done cho developer)

1. Đọc mã BR liên quan trong business-spec và mục tương ứng ở tài liệu này.
2. Migration (nếu có) → `pnpm db:migrate` → `pnpm db:codegen`.
3. Schema trong `packages/contracts` (nếu có message/DSL mới) → `pnpm contracts:gen`.
4. Logic thuần + test bảng (+ golden fixture nếu hai ngôn ngữ cùng dùng).
5. Nối IO (route / consumer / asset) + test tích hợp với Postgres thật.
6. UI + một kịch bản Playwright cho luồng chính (nếu là chức năng người dùng).
7. Chạy được trên **replay** (không phụ thuộc giờ giao dịch thật).
8. CI xanh; cập nhật `docs/superpowers/archive/` theo skill `archive-before-push`.

---

## 9. Thứ tự rủi ro kỹ thuật cần kiểm chứng sớm (spike)

| # | Rủi ro | Spike | Khi nào |
|---|---|---|---|
| 1 | DNSE có dữ liệu CW (`securityGroupId=EW`) và HĐTL lịch sử (`type=DERIVATIVE`) không (vnstock đã bị gỡ) | Gọi thử `/market/instruments` và `/price/ohlc` | P0 — **đã kiểm chứng 2026-11-23/24**: OHLC ngày CW và `VN30F1M` có (P0); danh sách HĐTL qua `/market/instruments?securityGroupId=FU` (mã KRX `41I1GC000` ↔ `symbolType` `VN30F1M`); CW (`EW`, 477 mã HOSE) **không có** giá thực hiện, tỷ lệ chuyển đổi, mã cơ sở, ngày đáo hạn → `cw_details` nhập tay CSV; thành phần VN30 có qua `indexName=VN30` (`docs/superpowers/notes/p2-dnse-stream.md`) |
| 2 | DNSE stream có HĐTL, CW, sự kiện phiên (giá ATO/ATC chính thức) không | Kết nối thử, ghi 1 phiên | đầu P2 — **một phần 2026-11-24**: giao thức, xác thực (HMAC `key:ts:nonce`, khác REST), giới hạn (200 cặp kênh×mã/kết nối, 10 kết nối, không wildcard) đã kiểm chứng live; sáng 2026-11-24 thị trường không giao dịch nên chưa có tick live. Từ lịch sử khớp lệnh REST 2026-11-23: có HĐTL, CW, chỉ số; ATO/ATC là nhiều lệnh khớp cùng giá, không phải một bản in; không có `seq` (dùng `totalVolumeTraded`); khối lượng cổ phiếu/CW theo đơn vị 10 cp. Còn chờ: độ trễ `ts`, sự kiện `session`, mất kết nối giữa phiên (`p2-dnse-stream.md`) |
| 3 | Dagster + Postgres + mọi process vừa RAM máy đích | `docker stats` khi replay ×10 | cuối P1 / P2 — **đã đo 2026-11-23 & 2026-11-28**: P1 đo `nightly_eod` (đỉnh Postgres 1,5 GB, Dagster ~1,2 GB; `docs/superpowers/notes/p1-ram-spike.md`). P2.11 đo lại 2026-11-28 với replay ngày VN thật ×10 trong 32 phút + 20 socket khách `/board?group=HOSE`: tổng đỉnh server 2.482 MiB (~2,4 GiB), cộng đỉnh EOD ~3,4 GiB, vừa VPS 8 GB; riêng `ingestor + archiver` 536 MiB vượt dòng 300 MiB (ingestor replay nạp cả file vào RAM; nguồn live chưa đo) (`docs/superpowers/notes/p2-ram-remeasure.md`) |
| 4 | Gộp frame 1/giây đủ mượt cho bảng giá 400 dòng | Đo FPS trình duyệt khi replay ×10 | P2 — **đã kiểm chứng 2026-11-28**: bảng 434 dòng `/board?group=HOSE` (ảo hóa, subscribe theo cửa sổ 53–81 kênh/tab) giữ 60 FPS (p95 frame 16,7 ms, 0 frame > 50 ms) khi đứng yên và khi cuộn, trong lúc 20 socket nhận ≤ 1 frame/s; Chromium headless, mật độ nháy giới hạn ở 12 mã có giao dịch trong bản ghi (`docs/superpowers/notes/p2-ram-remeasure.md`) |

---

## 10. Những gì cố ý **không** làm (YAGNI)

- Không mô phỏng sổ lệnh/độ sâu thị trường (D2).
- Không snapshot state chỉ báo (§4.3).
- Không event sourcing toàn hệ thống — chỉ sổ cái giao dịch là bất biến.
- Không message broker thứ hai, không Kubernetes, không service mesh.
- Không SSR đầy đủ: chỉ các route công khai có thẻ SEO và đoạn HTML tĩnh do API chèn (S12 R1).
- Không đa tiền tệ (chỉ VND).

---

## 11. Thay đổi so với architecture v0.1 (sẽ cập nhật vào architecture.md)

| Mục | v0.1 | Bây giờ |
|---|---|---|
| Khớp lệnh | Trong `stream-processor` (Python) | `worker/matcher` (TS) dùng `trading-core` chung với API |
| Notifier | `apps/notifier` riêng | Module trong `apps/worker` |
| State chỉ báo | Snapshot xuống Postgres | Tính lại từ nến khi khởi động |
| Screener giá | Job `UPDATE` mỗi phút | Tính lúc query từ `latest_prices` |
| SPA hosting | Cloudflare Pages | Caddy cùng origin + Cloudflare cache |
| Orchestrator | APScheduler → Dagster | Dagster từ P1 (P0 CLI) |
| Danh mục mã | `symbols` | `instruments` + `cw_details` + `future_details` |
| Luật thị trường | `market_rules` theo sàn | `market_rule_sets` theo scope, jsonb, có ngày hiệu lực |
| Cảnh báo 1D | Trong processor | Asset Dagster vector hóa |

---

## 12. Quyết định đã xác nhận (2026-11-21)

| # | Câu hỏi | Đã chốt |
|---|---|---|
| Q1 | Khớp lệnh chạy ở TS hay Python? | ✅ **TS** — `apps/worker` (matcher), luật viết một lần trong `packages/trading-core` |
| Q2 | LO xét khớp theo nến 1 phút hay theo quote mỗi giây? | ✅ **Nến 1 phút**; lệnh thị trường khớp ngay |
| Q3 | Máy chạy và orchestrator? | ✅ **Laptop + Cloudflare Tunnel cho dev/demo; VPS 8 GB (Hetzner CAX21 / VPS Việt Nam) khi deploy ở P8; Dagster từ P1** (đổi 11/2026: không đăng ký được Oracle — architecture ADR-20) |
