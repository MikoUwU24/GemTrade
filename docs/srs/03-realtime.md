# 03. Realtime (ingestor, processor, archiver)

Mã nguồn: `data/src/gemtrade_data/realtime/` và `marketdata/`. Ba dịch vụ Compose profile `realtime` ([01](01-overview.md)). Bus là Valkey; consumer group tạo với `id="$"` (chỉ đọc tick mới, `ensure_group` trong `realtime/stream_entries.py`).

## 1. Ingestor (`ingestor.py`, `cli.py`)

`gemtrade-data ingest --primary {binance,replay,dnse} [--standby {replay,rest_poll,none}] [--session {auto,hose,always}] [--replay-file F] [--standby-file F] [--replay-speed {1,10,60}] [--replay-market M] [--symbols A,B] [--standby-symbols A,B] [--poll-interval S] [--allow-replay-standby]`.

| Nguồn (`TickSource`) | File | Mô tả |
|---|---|---|
| `binance` | `marketdata/binance.py` | WebSocket `wss://stream.binance.com:9443/stream`; `sym = BINANCE:<cặp>`, scale 8 |
| `replay` | `realtime/sources.py`, `marketdata/replay.py` | Phát lại Parquet; ở chế độ `ingest` lặp lại khi hết file thay vì phát `CLOSED` |
| `dnse` | `realtime/dnse_stream.py` | WebSocket msgpack, kênh bảng `G1` |
| `rest_poll` | `realtime/rest_poll.py` | Standby: poll `/price/{symbol}/trades` |

Ràng buộc tham số (`_ingest_specs` trong `cli.py`): replay cần `--replay-file`; `--primary dnse|rest_poll --standby replay` bị từ chối trừ khi `--allow-replay-standby`; standby cùng loại cần `--standby-file` riêng; `--standby-symbols` chỉ hợp lệ khi `--standby rest_poll` (nếu `--standby` là `none` hoặc `replay` sẽ báo `ValueError`). Mọi nguồn dùng chung `QUEUE_LIMIT = 100_000` (`sources.py`).

### Danh sách mã theo sàn (`realtime/universe.py`, `cli.py`)

`gemtrade-data universe [--exchanges HOSE,HNX,UPCOM]` sinh danh sách mã cho stream DNSE trực tiếp từ bảng `instruments` thay cho câu SQL rời trong script vận hành:

- **Lọc và thứ tự ưu tiên** (`load_universe`, `validate_exchanges`, hằng `EXCHANGES = ("HOSE", "HNX", "UPCOM")`): chỉ lấy mã `status = 'listed'`, loại trừ chứng quyền (`kind = 'cw'`) và mọi mã không còn niêm yết (`status <> 'listed'`), và chỉ lấy các chỉ số thuộc `INDEX_SYMBOLS` (`adapters/dnse_source.py`: `VNINDEX`, `VN30`, `HNXINDEX`, `UPCOMINDEX`) để không đăng ký im lặng kênh chỉ số DNSE không phát. Thứ tự ưu tiên cố định: chỉ số → HĐTL VN30 (`kind = 'future'` khớp `VN30_FUTURE_LIKE_PATTERN = "41I1%"`) → cổ phiếu/ETF `HOSE` → `HNX` → `UPCOM`, mỗi nhóm sắp tăng dần theo `symbol`. Chỉ số và HĐTL `41I1%` luôn được gồm bất kể `--exchanges`; `plan_shards` giữ nguyên thứ tự nên kênh phiên, chỉ số, HĐTL và HOSE nằm ở các shard đầu.
- **Kiểm tra trần kết nối** (`check_budget`): kiểm `len(symbols) + len(SESSION_MARKETS)` so với `MAX_PAIRS_PER_CONNECTION * MAX_CONNECTIONS` (200 × 10 = 2.000 cặp) và trả về số kết nối cần dùng; vượt trần thì báo `ValueError` kèm tổng số cặp cần dùng (không tự nới giới hạn).
- **Đầu ra**: `stdout` in đúng một dòng gồm `CONTINUOUS_FUTURES_ALIASES` (`VN30F1M`, `VN30F2M`) nối với kết quả `load_universe`, phân tách bằng dấu phẩy; `stderr` in `<n> symbols, <k> connections`.

### Tập dự phòng `--standby-symbols` và seed khởi động (`cli.py`, `rest_poll.py`)

- `VnMarket` lưu `standby_symbols` (mặc định bằng toàn bộ `symbols` khi không truyền `--standby-symbols`, giữ nguyên hành vi cũ). Cả `--symbols` và `--standby-symbols` dùng chung `_parse_symbols` (cắt khoảng trắng và chuyển chữ hoa, bỏ phần tử rỗng). `resolve_standby_symbols` resolve alias qua `resolve_aliases` dùng cùng bảng `alias_resolver.aliases` đã nạp cho `--symbols` (không gọi lại `alias_resolver.resolve()`), khử trùng giữ thứ tự, và từ chối bằng `ValueError` nếu có mã nằm ngoài `--symbols`.
- `RestPollSource` nhận `market.standby_symbols` (đọc qua `symbols` và `interval_s`), nên `poll_interval_s` tính theo tập dự phòng (ví dụ ~440 mã HOSE giữ chu kỳ ~226 s/vòng thay vì ~796 s/vòng cho cả 3 sàn). Khi alias HĐTL đổi trong ngày, `run_ingestor` vẫn gọi `subscribe`/`unsubscribe` trên cả `DnseStreamSource` và `RestPollSource`.
- **Seed giá tham chiếu lúc khởi động**: `load_vn_market` gọi `seed_missing_references(settings, market.standby_symbols)` thay vì toàn bộ `market.symbols`, tránh việc hạn mức `secdef` (1.000/giờ) chặn khởi động hơn 1 giờ khi job `preopen_reference` 06:00 chưa chạy. Nếu có `skipped = len(market.symbols) - len(market.standby_symbols) > 0`, ghi ra `stderr`: `ingest: seed-reference skipped for <n> symbols outside --standby-symbols; the 06:00 job covers them`.
- **Phạm vi khi failover (Ruling 5)**: khi chuyển sang standby `rest_poll`, các mã nằm ngoài `--standby-symbols` (chẳng hạn cổ phiếu HNX/UPCoM khi dự phòng đặt ở tập HOSE) sẽ **không nhận tick mới** cho đến khi stream chính `dnse` nối lại và chạy `_backfill` lấp khoảng trống.

### Failover (`failover.py`, `ingestor.py`)

| Tham số | Giá trị |
|---|---|
| Im lặng để chuyển (`DEFAULT_SILENCE_MS`) | 30.000 ms không có **khung dữ liệu** (tick kể cả snapshot chỉ số, session event) |
| Khoẻ liên tục để quay lại primary (`DEFAULT_RECOVER_MS`) | 120.000 ms |
| Chu kỳ kiểm tra (`CHECK_INTERVAL_S`) | 1,0 s |
| Heartbeat | chỉ xoá cờ `disconnected`, **không** reset đồng hồ im lặng (`on_heartbeat`) |
| Ngoài phiên | không chuyển; im lặng trước giờ mở không tính |

Chuyển nguồn phát `SourceSwitchEvent` (`kind: "source_switch"`) qua `sys:session` và cập nhật `sys:state`; chỉ nguồn active được publish tick. `dnse` luôn subscribe thêm `VNINDEX` (`LIVENESS_INDEX`) để ATO/ATC không trade vẫn có khung.

**Dedupe tại ranh giới**: nguồn dùng seq (`dnse`, `rest_poll`: `seq = totalVolumeTraded`) chia sẻ dấu cao nhất theo (mã, ngày VN), lưu ở `ingest:seq:{YYYY-MM-DD}` (giá trị `"{seq}:{ts}"`, TTL `SEQ_TTL_S` = 4 ngày) trong cùng MULTI với XADD (`marketdata/bus.py`, `seq_marks.py`). Tick `vol = 0` (snapshot chỉ số) bỏ qua dấu. Tick của standby seq được giữ `HOLD_WINDOW_MS = 120_000` (tối đa `HOLD_LIMIT = 200_000`) và publish phần trên dấu khi quay lại. `binance`/`replay` dùng cửa sổ `(sym, ts, px, vol)` `DEFAULT_WINDOW_MS = 10_000` (`dedupe.py`).

**Ghi hàng loạt**: `FLUSH_BATCH_SIZE = 500` tick hoặc `FLUSH_INTERVAL_S = 0.005`, một pipeline XADD cho cả batch.

**Chính sách phiên** (`session_hours.py`): `SESSIONS` HOSE 09:00–11:30 và 13:00–14:45; `EARLIEST_OPEN = 08:45` (hợp đồng tương lai; mốc backfill "từ đầu phiên"). `--session auto` chọn `always` nếu mọi nguồn là crypto (`CONTINUOUS_MARKETS = {BINANCE}`), ngược lại `hose`. Trong chế độ `hose`, `session_with_live_phases`: pha ATO/CONT/ATC trực tiếp coi là trong phiên đến `LIVE_PHASE_CUTOFF = 15:00`. Thiếu dòng `trading_calendar` của hôm nay nghĩa là "ngày thường là ngày giao dịch" (`CachedTradingCalendar`, đọc lại mỗi `CALENDAR_RECHECK_S = 300`).

**Session event**: ingestor chuyển tiếp từ nguồn active và nguồn thị trường thật (`dnse`, `rest_poll`) kể cả khi standby, chỉ khi pha đổi; sự kiện cũ hơn pha đã publish bị bỏ (`LivePhases.record`).

### DNSE stream (`dnse_stream.py`, `dnse_messages.py`)

| Mục | Giá trị |
|---|---|
| Kênh | `tick_extra` (`TRADE_CHANNEL`, board `G1`), `market_index.{VNINDEX,VN30,HNX,UPCOM}`, `session.{STO,STX,UPX,FIO}.G1` (`SESSION_CHANNEL_PREFIX = "session."`); futures theo mã KRX |
| Giới hạn | `MAX_PAIRS_PER_CONNECTION = 200` cặp (kênh, mã) mỗi kết nối; `MAX_CONNECTIONS = 10` |
| Ping | `PING_INTERVAL_S = 25`; không có khung nào (kể cả pong) trong `LIVENESS_TIMEOUT_S = 60` thì coi là chết |
| Bắt tay | `HANDSHAKE_TIMEOUT_S = 30` |
| Lùi khi nối lại | `backoff_delays` (`marketdata/backoff.py`: gốc 1 s nhân đôi, jitter ±0,3; trần mặc định 30 s, riêng stream dùng `BACKOFF_CAP_S = 60`) |
| Chuyển kết nối chủ động | `MAX_CONNECTION_AGE_S = 7.5 * 3600` (server đóng ở 8 h); chờ `ROLLOVER_DELAY_S = 1`, nếu lặp trong `ROLLOVER_REPEAT_WINDOW_S = 60` thì dùng backoff |
| Backfill | REST `/price/{symbol}/trades` (`PAGE_LIMIT = 1000`, `MAX_PAGES = 50`, `dnse_trades.py`) sau mỗi lần nối lại và ở kết nối đầu, từ dấu đã lưu, nếu không có thì từ 08:45 |
| Pha phiên | REST `/market/trading-session` khi nối và mỗi `SESSION_SEED_INTERVAL_S = 60` trong phiên (`rest_poll.py`); `SESSION_MARKETS`: STO→HOSE, STX→HNX, UPX→UPCOM, FIO→`DERIVATIVES` |
| Ánh xạ pha | `AA1`→ATO; `AB1`,`BB1`,`AW9`→CONT; `AW8`→BREAK; `BC1`→ATC; `AC2`,`AB2`→CLOSED; `tradingSessionId` 10/40/30/99 → ATO/CONT/ATC/CLOSED (`SESSION_PHASES`, `TRADING_SESSION_PHASES`). Chưa kiểm với phiên live |
| Side | `BUY/SELL/UNSPECIFIED` hoặc 1/2/0 → `B/S/U` (số nguyên giả định, chưa kiểm live) |

**Khối ngoại** (F-23, BR-125, `--foreign-exchanges`, mặc định `HOSE`, rỗng để tắt): kênh `foreign` (`FOREIGN_CHANNEL`, board `G1`) cho mọi cổ phiếu HOSE trong danh sách, tính chung vào ngân sách 200 cặp/kết nối và 10 kết nối (`universe.py` `foreign_plan`/`plan_connections`; HNX/UPCOM bị từ chối vì dùng REST). Toàn thị trường hiện tại: 1.549 mã khớp + 4 kênh phiên + 434 cổ phiếu HOSE khối ngoại = 1.987/2.000 cặp, 10 kết nối (đo bằng fixture toàn thị trường trong `tests/test_stream_scale.py`; chỉ còn dư 13 cặp, mỗi mã HOSE mới tốn 2 cặp; khi khối ngoại HOSE không còn chỗ, `fit_foreign_to_capacity` chuyển các mã dư sang poller REST và log cảnh báo để tick vẫn chạy; `plan_shards` vẫn ném lỗi nếu riêng tick đã vượt). Khung được nhận theo kênh `foreign.G1` hoặc theo trường `totalBuyTradedAmount` khi `T` lạ; khung chỉ có khối ngoại không tính là còn sống (liveness chỉ theo tick). Ánh xạ trường lấy từ SDK và spike, **chưa kiểm trên phiên live**. Chỉ khả dụng khi `--primary dnse`; với nguồn chính khác thì khối ngoại tắt không báo (Minor còn treo).

**Poller khối ngoại HNX/UPCOM** (`realtime/foreign_poller.py`): trong pha `CONT` của sàn, mỗi `FOREIGN_POLL_INTERVAL_S = 900` s lấy `/price/{symbol}/foreign-trading` theo vòng từ mã chưa phục vụ đầu tiên, dừng vòng khi `foreign_budget` (`FOREIGN_HOURLY_LIMIT = 1_000`/giờ, chung với job đêm trong cùng process) hết; khoảng 1.107 mã trên 1.000 request/giờ, mỗi request cách nhau `FOREIGN_POLL_PACE_S = 3.6` s (đúng nhịp ngân sách), nên mỗi mã thực tế được làm mới khoảng 66 phút một lần chứ không phải 15 phút. 404/400 lẻ của một mã thành `SourceSymbolError` và chỉ bỏ qua mã đó; 401/403 là lỗi xác thực.

Mã được kiểm với `instruments` (server chấp nhận kênh bất kỳ rồi im lặng). `VN30F1M`/`VN30F2M` trong `--symbols` được resolve qua `continuous_futures` bằng `AliasResolver` (`realtime/alias_resolver.py`) lúc khởi động và tự động làm mới mỗi khi ngày giao dịch của đồng hồ đổi (`run_ingestor` gọi `refresh()`, gọi `unsubscribe`/`subscribe` trên `DnseStreamSource` và `RestPollSource`, và ghi log INFO `alias roll <ALIAS>: <old> -> <new>`; lỗi đọc giữ nguyên danh sách hiện tại và ghi cảnh báo; mã hợp đồng thật yêu cầu trực tiếp không bao giờ bị unsubscribe khi alias đảo).

### Quy trình vận hành ngày giao dịch (laptop live)

Cho tới khi kiểm tra ngâm bộ nhớ nhiều ngày (F5 memory soak) đạt hoặc triển khai trên VPS, quy trình vận hành cho mỗi ngày giao dịch live trên laptop là **khởi động lại các dịch vụ realtime trước 08:30 giờ VN** (trước phiên ATO phái sinh 08:45):

```bash
docker compose -f infra/docker-compose.yml --profile realtime restart ingestor processor archiver
```

(hoặc dừng rồi chạy lại `pnpm realtime:up`). Việc khởi động lại trước phiên đảm bảo bộ nhớ sạch, tải lại `reference_prices` và `continuous_futures` cho ngày mới, và xoá các `quote:*` tồn đọng từ ngày cũ.

### `rest_poll` và hạn mức (`rest_poll.py`, `dnse_budget.py`)

| Hạn mức DNSE (mỗi khoá) | Giá trị |
|---|---|
| trades | 10.000/giờ, 100.000/ngày (`TRADES_*_LIMIT`) |
| trading-session | 1.000/giờ (`SESSION_HOURLY_LIMIT`) |
| secdef | 1.000/giờ, 10.000/ngày (`SECDEF_*_LIMIT`) |
| `rest_poll` được dùng | `POLL_SHARE = 0.7` của trades; phần còn lại cho backfill |

Chu kỳ poll = `max(MIN_INTERVAL_S = 5, 3600·N/(10000·0,7), N·SESSION_SECONDS/(100000·0,7))` giây với N mã; `SESSION_SECONDS` = 15.300 (4,25 giờ phiên HOSE), nên thực tế `max(5 s, ≈0,514 s × N)` (25 mã ≈ 12,9 s). `--poll-interval` nhỏ hơn mức sàn bị từ chối. Chỉ poll trong phiên; ngoài phiên kiểm lại đồng hồ mỗi `IDLE_CHECK_S = 30`. Cửa sổ giờ/ngày theo giờ VN (`RequestBudget`, an toàn đa luồng).

## 2. Processor (`processor.py`)

`gemtrade-data process [--clock {live,replay}] [--consumer processor-1]`. Group `processor` đọc `md:ticks`: `batch_size = 500`, `block_ms = 200`.

| Hành vi | Chi tiết |
|---|---|
| Nến 1m (`bar_builder.py`) | Bucket theo `ts` sự kiện (`MINUTE_MS = 60_000`, giờ VN); tick trễ ≤ `DEFAULT_LATE_MS = 5_000` (theo từng mã) còn sửa nến và upsert lại; muộn hơn thì log rồi bỏ |
| Ghi `ohlcv_1m` | Nến đóng đưa vào `proc:ohlcv_1m:pending`; flush mỗi `flush_interval_s = 1,0` qua `upsert_bars_1m` (`bars_repo.py`), lỗi thì giữ đệm và thử lại |
| Quote | Ghi hash `quote:{sym}`; publish ≤ 1 lần/250 ms/kênh (`Coalescer`, `PUBLISH_INTERVAL_MS = 250` là mặc định `publish_interval_ms`; không có biến môi trường hay cờ CLI; gateway gộp tiếp 1 frame/giây/kết nối) và một lần khi nến đóng; XACK trong cùng MULTI với hash và publish; khởi động lại bỏ qua entry ≤ `last_id` của mã; bản ghi hỏng trong `quote:*`/`bar1m:*` khi khôi phục bị bỏ qua và ghi cảnh báo; khi đồng hồ hoặc tick replay lùi > `REPLAY_REWIND_MS = 60_000` thì đặt lại đồng hồ replay và trạng thái nến/quote của mã |
| Quote đầu ngày | Seed `px = ref`, `vol = 0`, chuyển ngày theo **đồng hồ**, không theo tick đầu tiên; giới hạn đọc lại mỗi `reference_reload_s = 300` |
| Giới hạn giá | Ưu tiên `reference_prices` của ngày; không có thì `ohlcv_1d.close` gần nhất + biên phẳng (`price_band.py`): CW/future 7%, HOSE 7%, HNX 10%, UPCOM 15%, index và crypto không biên (ceil = floor = 0; `ref = 0` cũng (0,0)); `chgPct` làm tròn 2 số, `ref = 0` cho 0,0 |
| Pha phiên | Từ `sys:session` và `sys:state` (mặc định `CLOSED`); crypto luôn `CONT`; mã future dùng market `DERIVATIVES`, mã khác dùng `exchange` của instrument, mặc định `HOSE` |
| Kênh quote | `idx:{sym}` nếu `kind = index`, ngược lại `q:{sym}` (`quote_channel`) |
| Crypto | `BINANCE:*` chỉ ở Valkey, không ghi `ohlcv_1m` |
| Mã lạ | Log một lần, ack, bỏ qua |
| Time & sales (F-23, BR-127) | Mỗi tick (trừ chỉ số) thêm tuple JSON `[ts, px, vol, side]` vào list `trades:{sym}:{ngày VN}`: một `EVAL` Lua gom `LPUSH`/`LTRIM 0 499` (`TIME_SALES_MAX_ROWS = 500`)/`EXPIRE TRADES_TTL_S = 345_600` theo từng list, nằm trong MULTI trước `XACK`; replay xoá list khi tua lại. Đo 7×12.000 tick, 500/lô: 16 mã 8.213 → 8.025 tick/s (−2,29%), 1.541 mã 5.075 → 5.069 (−0,13%) |
| Cảnh báo 1m & tick-price (`alerts/engine.py`, `alerts/store.py`) | Khi có `AlertEngine`, `Processor` đăng ký thêm kênh `alerts:changed` (`ALERTS_CHANGED_CHANNEL` trong `gemtrade_data.contracts`, payload `AlertChangeEvent`), nạp cảnh báo `1m` đang hoạt động và làm nóng `IndicatorBank` từ `load_recent_bars_1m` (`bars_repo.py`, tối đa 600 nến); Postgres lỗi lúc khởi động không chặn quote — `AlertEngine.resync()` thử lại mỗi `alerts_retry_s = 5` s, rồi mỗi `alerts_resync_s = 60` s đối chiếu cảnh báo `active` (theo `updated_at`) để vá thông điệp `alerts:changed` bị lỡ; tick-price là điều kiện **mức** (`price >= X` / `price <= X` đúng tại tick, không cần cắt qua), dùng chỉ mục ngưỡng sắp thứ tự + `bisect`; nến đóng sửa lại (`bar.start_ms <= _last_closed_ms`) bị bỏ qua để không đẩy chỉ báo hay bắn lại, replay quay vòng gọi `AlertEngine.reset_symbol`; `AlertEngine.commit_firing` kiểm tra lại `may_fire` rồi gọi `PgAlertStore.record_firing` (UPDATE `alerts … AND status = 'active'` trước, cảnh báo đã tạm dừng/xoá trả `inactive` và bị gỡ khỏi bộ nhớ) ghi `alert_events` + `notifications` + cập nhật `alerts` trong một transaction Postgres **trước** `pipe.execute()`; lỗi `psycopg.Error` giữ lần bắn trong `proc:alerts:pending` (ghi cùng MULTI với XACK) và thử lại sau `alerts_retry_s`, nên quote/nến vẫn chạy khi Postgres ngừng; rồi publish `user:{userId}` `{"evt":"notification","id":…,"type":"alert_fired"}` **sau** `pipe.execute()` |

**Độ trễ đo được** (AT-S4-10, `docs/superpowers/notes/p2-latency.md`): từ `XADD md:ticks` tới trình duyệt nhận dòng `q` đầu tiên chứa tick, replay ×1, 20 tab, processor 250 ms: p50 0,76 s, **p95 1,24 s** (SLO kiến trúc p95 ≤ 1,5 s đạt), p99 1,55 s. Riêng tới `PUBLISH q:{sym}`: p50 0,25 s, p95 0,9 s (với `--clock replay` đồng hồ của `Coalescer` chỉ tiến khi có tick); phần còn lại là `FrameBatcher` của gateway (kiểm mỗi 250 ms, gửi khi đã ≥ 1 s từ khung `q` trước); gateway → trình duyệt vài ms. Valkey ~10 PUBLISH/s trong lần đo. Đo lại bằng `apps/web/e2e/latency-probe.mjs`.

## 3. Archiver (`archiver.py`)

`gemtrade-data archive [--consumer archiver-1]`. Group `archiver`.

| Ngưỡng | Giá trị |
|---|---|
| Flush khi đệm đạt | `DEFAULT_MAX_ROWS = 50_000` dòng hoặc `DEFAULT_MAX_AGE_MS = 300_000` (5 phút, đếm từ lần đầu đệm khác rỗng) |
| Đọc | `batch_size = 1000`, `block_ms = 1000`; đệm đầy thì ngừng đọc |
| Ngân sách lỗi | `max_flush_failures = 3` lần liên tiếp rồi ném lỗi (supervisor khởi động lại, đọc lại entry pending); chờ `retry_delay_s = 1,0` giữa các lần |
| XACK | theo khối `ACK_CHUNK_SIZE = 1000`, **sau** khi file bền |

Ghi file: `{bronze}/{src}/ticks/dt={ngày VN}/{id đầu}-{id cuối}.parquet` (id stream đổi `-` thành `_`); ghi `*.tmp`, `fsync`, `os.replace`, rồi fsync chuỗi thư mục. Khởi động xoá `*.tmp` mồ côi. SIGTERM flush đệm rồi thoát. Không cần `DATABASE_URL`; `BRONZE_URI` phải là `file://` (`_bronze_ticks_dir` thêm hậu tố `/bronze`). Entry hỏng hoặc đã bị trim thì log và ack.

## 4. Khoá Valkey

| Khoá / kênh | Kiểu | Ghi bởi | Đọc bởi | Ghi chú |
|---|---|---|---|---|
| `md:ticks` | stream | ingestor (`TickBus`), `md live` | processor, archiver | `MAXLEN ~ 2.000.000` (`DEFAULT_MAXLEN`); trường mọi giá trị là chuỗi |
| `sys:session` | pub/sub | ingestor, `md replay` | processor, api `/ws` | `SessionEvent`, `ClockEvent`, `SourceSwitchEvent`; gateway `/ws` chỉ chuyển tiếp `session` của market `HOSE` (`BOARD_SESSION_MARKET`, khớp `hello`) và `source_switch`, bỏ pha của market khác |
| `sys:state` | hash | `TickBus.publish_sys`, `set_active_source` | processor, api | `phase:{market}` = JSON `{"phase","ts"}`; `source`; `source_ts`; ghi cùng MULTI với mỗi publish |
| `ingest:seq:{YYYY-MM-DD}` | hash | ingestor | ingestor | mã → `"{seq}:{ts}"`, TTL 4 ngày |
| `quote:{sym}` | hash | processor; `us-ingestor` cho mã Mỹ (giá cuối realtime hoặc tóm tắt phiên của mã trễ) | api (`/quotes`, snapshot WS) | trường `json` (Quote), `last_id` |
| `foreign:{sym}` | hash | ingestor (stream HOSE, poller HNX/UPCOM; `realtime/foreign_store.py`) | api `/market/foreign/*` | `ForeignFlow` JSON của phiên gần nhất (có thể là phiên trước tới khi hết TTL; API lọc theo ngày VN); Lua chỉ ghi khi `ts` mới hơn; TTL `FOREIGN_TTL_S = 345_600` |
| `trades:{sym}:{YYYY-MM-DD}` | list | processor | api `/market/trades/:symbol` | tuple `[ts, px, vol, side]`, mới nhất trước, tối đa 500, TTL 4 ngày (BR-127) |
| `bar1m:{sym}` | hash | processor | api (snapshot WS) | trường `json` (BarEvent) |
| `q:{sym}` | pub/sub | processor | api `/ws` | Quote, ≤ 1/250 ms |
| `idx:{code}` | pub/sub | processor | api `/ws` | Quote của chỉ số, ≤ 1/250 ms (`VNINDEX`, `VN30`, `HNXINDEX`, `UPCOMINDEX`, khớp `INDEX_SYMBOLS` của `dnse_source.py`; web đăng ký đúng các mã này) |
| `bar:{sym}:1m` | pub/sub | processor | api `/ws` | BarEvent; đang hình thành bị gộp ≤ 1/250 ms, nến đóng publish ngay |
| `md:bars:1m` | stream | processor | worker (group `matcher`) | nến đóng, `MAXLEN ~ 1.000.000`; trường `v`, `sym`, `b` (JSON mảng), `closed` |
| `trade:orders` | pub/sub | api | worker | `{v: 1, orderId}` kích hoạt khớp ngay lệnh `MKT` |
| `alerts:changed` | pub/sub | api (alerts), `alerts_housekeeping` | processor | `AlertChangeEvent` `{"id", "op": "upsert" \| "delete"}` (`packages/contracts`) cập nhật động `AlertEngine` |
| `proc:ohlcv_1m:pending` | hash | processor | processor | `"{sym}\|{start_ms}"` → JSON nến chưa vào `ohlcv_1m` |
| `proc:alerts:pending` | hash | processor | processor | `"{alertId}\|{barTsMs}"` → JSON lần bắn cảnh báo chưa commit được vào Postgres (thử lại sau `alerts_retry_s`) |
| `proc:sessions` | hash | processor | processor | market → pha, khôi phục khi khởi động |
| `fresh:{sym}` | hash | `us-ingestor` (`international/freshness.py`) | api (`market/freshness.ts`: `/quotes`, watchlists, instrument, account), worker (`matcher/us-freshness.ts`) | Mã Mỹ: `class` ∈ `realtime\|delayed\|lost`, `asOf` (ISO UTC, giờ **kết thúc** nến trễ); TTL 4 ngày (BR-174). Không có trên WS |
| `fresh:fail:{sym}` | string | `us-ingestor` | `us-ingestor` | Đếm lượt poll trễ lỗi liên tiếp; 2 lượt (`LOST_FAILURE_THRESHOLD`) đặt `fresh:{sym}.class = lost` (BR-175); TTL 4 ngày |
| `market:us:last_ok` | string | `us-ingestor` | `us-ingestor`, api, worker | Thời điểm cập nhật thành công gần nhất của thị trường Mỹ (ISO UTC); worker dùng làm khoá đợt suy giảm cho thông báo `market_degraded` (`dedupe_key = market_degraded:us:{last_ok}`, BR-176); api và worker tự suy ra `degraded` khi trong phiên mốc này cũ ≥ 30 phút hoặc thiếu sau giờ mở cửa + 30 phút (`deriveMarketStatus`/`isFeedStale` trong `packages/trading-core/src/market-health.ts`), nên `us-ingestor` chết cũng chặn lệnh |
| `market:us:status` | string | `us-ingestor` (`Freshness.market_status`) | api (`ORDER_MARKET_DEGRADED`, `marketStatus` của tài khoản), worker | `open`, `closed`, `degraded` (≥ 30 phút không cập nhật trong phiên, BR-176); đổi trạng thái phát `source_switch` (`alpaca` ↔ `degraded`) lên `sys:session:us` và `sys:state:us` |
| `sys:state:us` | hash | `us-ingestor` (`MarketSysBus(valkey, "us")`) | (chưa có) | `source` (`alpaca`/`degraded`), `source_ts`; tách khỏi `sys:state` của VN (R8) |
| `sys:session:us` | pub/sub | `us-ingestor` (`MarketSysBus`) | (chưa có) | `SourceSwitchEvent` của thị trường Mỹ; không phát lên `sys:session` nên client WS VN không nhận |
| `market:{m}:status`, `market:{m}:last_ok`, `sys:state:{m}`, `sys:session:{m}` (`m` = `xetra`, `lse`, `paris`, `tse`) | như các khoá `us` | `intl-ingestor` | api (`readMarketStatus`, `marketStatuses` của tài khoản, `ORDER_MARKET_DEGRADED`), worker (`notifyMarketDegraded`) | Cùng nghĩa với khoá `us`; giờ nghỉ trưa TSE tính là đóng cửa; chỉ thị trường bị ảnh hưởng chuyển `degraded` |
| `md:bars:15m` | stream | `us-ingestor` (`DelayedBarBus`) | worker (group `matcher15`) | Nến 15 phút trễ của mã Mỹ (feed `sip`), `MAXLEN ~ 1.000.000` (`BARS_15M_STREAM_MAXLEN`); cùng dạng trường với `md:bars:1m` |
| `bar15:{sym}` | pub/sub | `us-ingestor` | (chưa có consumer ở gateway/web) | `BarEvent` 15 phút của mã Mỹ trễ; kênh được `CHANNEL_PATTERN` cho phép |
| `user:{userId}` | pub/sub | api (watchlist, trading), worker, processor | api `/ws` | `watchlist_changed`, `order_changed`, `fx_order_changed` (worker vòng đổi tiền, sau commit), `notification` |
| `risk:warn:{accountId}` | string | worker (risk check) | worker (risk check) | `SET NX EX 1800`, giới hạn cảnh báo ký quỹ tối đa 1 lần / 30 phút |
| `login_fail:{email}:{ip}` | counter | api auth | api auth | TTL 900 s |
| `delete_fail:{userId}` | counter | api auth | api auth | TTL 900 s |
| `resend_verify:{userId}` | string | api auth | api auth | `SET NX EX 60` |

Valkey chạy `noeviction` với 256 MB: đầy thì ghi lỗi `OOM` thành `BusFullError` (gợi ý `XTRIM md:ticks MAXLEN 0`).

## 5. CLI `md` (dev, `cli.py`, `marketdata/`)

| Lệnh | Việc |
|---|---|
| `md live --symbols A,B [--source binance] [--seconds N]` | Binance → `md:ticks` |
| `md record --symbols A --minutes M --out F` | Ghi Binance ra Parquet |
| `md replay --file F [--speed {1,10,60}] [--market M]` | Phát lại vào `md:ticks`; chờ `(ts_sau − ts_trước)/speed`, trần `MAX_WAIT_SECONDS = 5`; phát `session` (`CONT` rồi `CLOSED`) và `clock` mỗi khi giây đổi trên `sys:session`; `--market` mặc định `HOSE` cho mã VN trần, ngược lại tiền tố mã |
| `md build-replay --src dnse --date D --out F [--bronze-dir DIR]` | Gộp tick bronze một ngày thành file replay sắp theo `(ts, seq)`, `(sym, seq)` lặp chỉ giữ một, snapshot `vol 0` được giữ |

File replay cần cột `v, src, sym, ts, px, vol, side` (`REQUIRED_COLUMNS`). Replay VN cần `ingest --replay-market HOSE` và `process --clock replay` (đồng hồ theo tick).

## 6. Bảng DB do realtime sở hữu

`ohlcv_1m` (hypertable chunk 7 ngày, nén sau 30 ngày, `db/migrations/20261222000001_ohlcv_1m.sql`) cùng ba view tổng hợp liên tục `ohlcv_5m`, `ohlcv_15m`, `ohlcv_1h` (`materialized_only = false`, làm mới mỗi phút, `start_offset` 30 ngày, `db/migrations/20270118000005_ohlcv_cagg_refresh_window.sql`; `20270118000006..8` làm mới toàn bộ một lần). Policy chỉ tổng hợp lại bucket bị vô hiệu, nên nến 1m ghi muộn (replay ngày cũ, backfill, processor ngừng) vào được view trong ≤ 1 phút. Dưới watermark, phần real-time của view không đọc `ohlcv_1m` thô, nên nến 1m **cũ hơn 30 ngày** ghi sau đó không hiện ở 5m/15m/1h cho tới khi chạy tay `CALL refresh_continuous_aggregate('ohlcv_5m', from, to)` (và `ohlcv_15m`, `ohlcv_1h`; mỗi lệnh một câu, ngoài transaction; xem `README.md`); `reference_prices` (ghi bởi `seed-reference`, đọc bởi processor và api).

## 7. Giới hạn vận hành & kiểm thử sức bền bộ nhớ (S7 Task F5)

- **Kiểm thử replay 2 giờ (2026-12-01, `docs/superpowers/notes/s7-memory-soak.md`)**: phát lại `dnse-2026-11-30.parquet` ở tốc độ `×60` (~20 phiên mô phỏng trong 122 phút, lấy mẫu `docker stats --no-stream` mỗi 60 s). Độ dốc RSS sau 30 phút làm nóng (phút 30–122):
  - `ingestor`: **+0,16 MiB/h** (ổn định 657,5–659,2 MiB; nền cao do nạp Parquet vào RAM ở chế độ replay).
  - `processor`: **+0,05 MiB/h** (ổn định 57,6–58,9 MiB).
  - `archiver`: **+2,83 MiB/h** (dao động 152,9–171,5 MiB theo chu kỳ xả 50.000 dòng).
  - `valkey`: phẳng quanh **234,6 MiB** dưới trần 256 MiB (`noeviction`, 0 OOM) khi `md:ticks` và `md:bars:1m` chạm `MAXLEN`.
- Cả ba tiến trình Python đều đạt ngưỡng `< 5 MiB/h`; với VPS chạy nhiều ngày liên tục nên đặt `valkey` `maxmemory >= 512mb` để có dư địa khi cả hai stream đầy.

## 8a. XETRA, LSE, Paris, TSE: `ingest-intl` (F-31, P9.2)

Một tiến trình `gemtrade-data ingest-intl [--markets xetra,lse,paris,tse]` (Compose `intl-ingestor`, profile `realtime`, `international/intl_ingest.py`), mỗi thị trường một vòng lặp; `ingest-us` không đổi.

- **Nguồn**: Yahoo chart API, nến 15 phút, một request mỗi mã, cách nhau 1 s (`YahooDelayedSource`, `international/yahoo_delayed_source.py`); dùng lại `poll_delayed`/`backfill_delayed_session` nên nến chỉ lưu khi đủ 15 phút tuổi và không sau `closes_at`, poll tới `closes_at + 30 phút`. Lô Yahoo thiếu nến của một phần mã ném `PartialBarsError` mang các nến đã có; mã thiếu bị tính một lượt lỗi. Mã LSE phải có `currency = GBp`.
- **Phiên**: `trading_calendar` của thị trường; nến bắt đầu trong `[break_starts_at, break_ends_at)` (nghỉ trưa TSE 02:30–03:30 UTC) bị bỏ.
- **Ghi**: `ohlcv_15m_delayed`, `md:bars:15m`, `bar15:{sym}`, `quote:{sym}`, `latest_prices`, `fresh:{sym}`; khoá thị trường như mục 6.
- Mã EU/JP luôn `delayed`; `/bars` `1m`/`5m` trả `422`.

## 8. Thị trường Mỹ: `ingest-us` (F-31, `international/`)

Một tiến trình `gemtrade-data ingest-us [--us-realtime]` (Compose `us-ingestor`, profile `realtime`) thay cho ingestor + processor DNSE với mã Mỹ; không dùng `md:ticks`.

- **Rổ** (`us_ingest.py`, `load_us_baskets`): nhóm `US_REALTIME` (30 mã) và phần còn lại của `US_UNIVERSE`. Cờ `--us-realtime` **và** đủ `ALPACA_API_KEY`/`ALPACA_API_SECRET` mới bật luồng IEX (`resolve_us_realtime_mode`); thiếu một trong hai thì cả 30 mã đi đường trễ. Mỗi lượt poll trễ còn thêm các mã Mỹ `listed` mà tài khoản quốc tế nào đó đang giữ (`load_held_us_symbols`, đọc lại mỗi lượt), nên mã đã rời rổ vẫn có giá và vẫn khớp lệnh bán (BR-171). `US_UNIVERSE`/`US_REALTIME` chỉ đọc lúc khởi động: sửa rổ (`seed-international`) thì khởi động lại `us-ingestor`.
- **Vòng lặp** (`run_us_ingest`): ngủ tối đa 60 s; lượt poll trễ ở phút 1, 16, 31, 46 mỗi giờ trong phiên và tới 30 phút sau `closes_at` (`delayed_poll_session`, `POST_CLOSE_POLL_WINDOW`; nến kết thúc cách đây ≥ 15 phút, mốc cắt không quá `closes_at`, nên nến 15:30 và 15:45 ET, hoặc 12:30/12:45 ngày nửa phiên, được lưu lúc 16:01/16:16 ET); lượt tỷ giá mỗi 900 s (`FX_POLL_INTERVAL_SECONDS`) từ thứ Hai đến thứ Sáu theo UTC, kể cả ngoài phiên (cuối tuần Yahoo không tick, lệnh đổi tiền đặt lúc đó hết hạn sau 60 phút); khi `degraded`, mỗi 15 phút (`RECOVERY_RETRY_INTERVAL`) bù nến trước rồi mới trả trạng thái về `open`; ngoài phiên (từ `trading_calendar` market `us`) không poll giá. Lượt trễ được tính là "đến hạn kể từ lần kiểm trước" (`delayed_slots_due`): lượt tỷ giá chậm thì lượt trễ chạy muộn chứ không bị bỏ; lượt đã qua cửa sổ poll thì ghi cảnh báo. Mỗi vòng chạy trong `try/except`: lỗi Postgres/Valkey được ghi log và vòng sau chờ lùi lũy tiến (1 s nhân đôi, tối đa 60 s) thay vì thoát tiến trình.
- **Poll trễ** (`delayed_poller.py`, `poll_delayed`): Alpaca `feed=sip`, `15Min`, lô ≤ 100 mã; chỉ lưu nến có `ts + 15 phút ≤ min(now − 15 phút, closes_at)` (RF6, không lưu nến sau giờ đóng cửa); tiếp tục từ nến cuối đã lưu của từng mã nhưng không sớm hơn `opens_at`, và chỉ giữ nến bắt đầu trong `[opens_at, closes_at)` (`is_in_session`; không lưu nến trước giờ mở cửa hay tối hôm trước; bù nến ban đêm cùng giới hạn); upsert idempotent vào `ohlcv_15m_delayed` (`us_bars_repo.py`); ghi `md:bars:15m`, `bar15:{sym}`, `quote:{sym}` (tóm tắt phiên) trong một `MULTI`; `Freshness.mark_success` ghi `asOf` = giờ kết thúc nến. Trạng thái lượt: `success|partial|failed`.
- **Luồng IEX** (`alpaca_stream.py`, `AlpacaIexStream`): `wss://stream.data.alpaca.markets/v2/iex`, đăng ký `bars` và `trades`; nến phút vào `ohlcv_1m` (`PgRealtimeBarsStore`), `md:bars:1m`, `bar1m:{sym}`, `bar:{sym}:1m`; giá khớp vào `quote:{sym}` và `q:{sym}`, gộp ≤ 1 lần/giây/mã; lùi lũy tiến tối đa 60 s khi mất kết nối; trong lúc mất kết nối 30 mã chuyển sang `delayed` và được poll cùng các mã khác; khi nối lại, bù các phút thiếu bằng REST `feed=iex` trước khi tiếp tục. Nến có thời điểm bắt đầu ngoài `[opens_at, closes_at)` bị bỏ (không vào `ohlcv_1m`, `md:bars:1m`, `latest_prices`), kể cả khi bù sau nối lại; giao dịch ngoài giờ vẫn cập nhật `quote:{sym}`. Mọi lỗi khác lỗi xác thực (Valkey, Postgres, lỗi của vòng gộp giá) được xử lý như mất kết nối: ghi log, chuyển 30 mã sang `delayed`, nối lại; tác vụ luồng chết thì `run_us_ingest` khởi động lại sau thời gian lùi (`_StreamSupervisor`, tối đa 60 s). Lỗi xác thực, lỗi 406 (quá một kết nối) và lệnh dừng là kết thúc, không khởi động lại. **Ánh xạ trường chưa kiểm trên phiên live** (fixture `data/tests/fixtures/alpaca/stream_*.jsonl`).
- **Độ tươi** (`freshness.py`): `fresh:{sym}`, `fresh:fail:{sym}`, `market:us:last_ok`, `market:us:status`; ngưỡng 30 phút (`DEGRADED_AFTER`), 2 lượt lỗi (`LOST_FAILURE_THRESHOLD`). Chế độ suy giảm giữ lệnh chờ (kể cả qua giờ đóng cửa, xem `07-trading.md`); bù nến thiếu chạy từ nến cuối đã lưu và phải thành công trước khi `market:us:status` về `open`; `sync-us-daily` bù nến phiên trước.
- **Tỷ giá** (`fx_poller.py`): Yahoo nến 15 phút của `EURUSD=X`, `GBPUSD=X`, `JPY=X` (cặp lưu `EURUSD`, `GBPUSD`, `USDJPY`) vào `fx_rates` (`source = 'yahoo'`, đóng cửa không-null cuối cùng, `numeric(18,8)`).
- **Phát lại** (`us_replay.py`, `gemtrade-data replay-us --fixture data/tests/fixtures/us_replay_session.json [--valkey-only]`): ghi lại một phiên Mỹ vào cùng các luồng nến, tóm tắt phiên và khoá độ tươi trên cho demo và E2E (`apps/web/e2e/international.spec.ts`); không có tick khớp lệnh nên giá mã realtime chỉ đổi theo từng nến 1 phút.
- Bảng DB: `ohlcv_15m_delayed` (hypertable chunk 7 ngày, nén sau 30 ngày, `PK (symbol, ts)`), `fx_rates`, ghi vào `ohlcv_1m` cho 30 mã realtime (`20270607000007_ohlcv_15m_delayed.sql`, `20270607000008_fx.sql`).
