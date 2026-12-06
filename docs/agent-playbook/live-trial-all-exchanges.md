# Runbook thử nghiệm phiên live toàn thị trường (HOSE + HNX + UPCoM, F-02)

Tài liệu vận hành cho một phiên giao dịch thật chạy `ingestor` phủ cả 3 sàn (`HOSE`, `HNX`, `UPCOM`, chỉ số, HĐTL VN30) trong khi giữ nguồn dự phòng `rest_poll` và `seed_missing_references` lúc khởi động ở tập ưu tiên `HOSE`.

> **Nghiệm thu:** Tiêu chí AT **"HNX/UPCoM có tick thật"** (`F-02` trong `docs/traceability.md`) vẫn ở trạng thái `🟡` cho tới khi hoàn tất runbook này trong một phiên giao dịch thật mà không chạm tiêu chí dừng ở mục 4.

---

## 0. Điều kiện tiên quyết: nâng cấp stack

Stack live trước đây chạy code S6 từ `.worktrees/main-live` (chưa có cờ `--standby-symbols` và chưa có migration S7). Nếu chạy lệnh ở mục 2 trên image cũ, `ingestor` sẽ thoát ngay lúc phân tích tham số (`argparse`) khiến cả thị trường (kể cả HOSE) mất dữ liệu. Thực hiện đúng theo thứ tự sau **trước** khi vào mục 1:

1. **Merge & build từ `main` mới nhất:** Nhánh `feat/realtime-all-exchanges` đã được merge vào `main`; luôn chạy `pnpm realtime:up` (gồm `--build`) từ một checkout `main` mới nhất — **không bao giờ** dựng hoặc khởi động lại từ `.worktrees/main-live`.
2. **Áp migration S7 lên dev DB:** Chạy `pnpm db:migrate` (áp các migration còn thiếu, gồm `db/migrations/20270222*`), rồi hoàn nguyên phần nhiễu chunk TimescaleDB trong `db/schema.sql` (`git checkout -- db/schema.sql`, theo `CLAUDE.md`).
3. **Chạy nháp 1 phiên HOSE-only trên code mới:** Dùng `universe --exchanges HOSE` (không truyền `--standby-symbols`), xác nhận đúng 3 shard `dnse stream subscribed` và độ trễ `processor` bình thường suốt phiên.
4. **Phiên sau đó mới chạy toàn thị trường:** Chỉ chuyển sang mục 2 ở một phiên giao dịch tiếp theo sau khi bước 3 đã sạch.

Điều kiện môi trường trước giờ mở cửa:
- Compose stack `gemtrade` đang chạy (`pnpm db:up`), `infra/.env` đã có `DNSE_API_KEY` / `DNSE_API_SECRET` và `NOTIFY_LINK_SECRET` (≥ 32 ký tự — bắt buộc để khởi động `api` và worker role `notifier`).
- Không chạy trên máy cùng lúc nhiều tiến trình `ingestor`/`processor` lạc từ worktree khác.

---

## 1. Trước 08:30 giờ VN: kiểm tra `reference_prices`

Job Dagster `preopen_reference` (lịch `preopen_reference_schedule` lúc 06:00 VN thứ 2–6) điền `reference_prices` cho toàn bộ mã niêm yết. Khi `ingest` chạy với `--standby-symbols`, bước khởi động chỉ gọi `seed_missing_references` cho tập dự phòng (HOSE + chỉ số + HĐTL) và bỏ qua phần HNX/UPCoM để tránh bị hạn mức `secdef` (1.000 request/giờ) chặn khởi động.

Chạy câu SQL sau để kiểm tra đủ giá tham chiếu cho cổ phiếu/ETF niêm yết (mốc đo ngày 2026-12-04: **1.541** cổ phiếu/ETF = 434 HOSE + 299 HNX + 808 UPCoM; câu SQL kiểm động `missing = 0`):

```bash
docker exec gemtrade-postgres-1 psql -U gemtrade -d gemtrade -c "
WITH today AS (
  SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d
)
SELECT
  i.exchange,
  COUNT(*) AS listed_count,
  COUNT(r.symbol) AS ref_count,
  COUNT(*) - COUNT(r.symbol) AS missing
FROM instruments i
CROSS JOIN today t
LEFT JOIN reference_prices r
  ON r.symbol = i.symbol AND r.trading_date = t.d
WHERE i.status = 'listed'
  AND i.kind IN ('stock', 'etf')
  AND i.exchange IN ('HOSE', 'HNX', 'UPCOM')
GROUP BY i.exchange
ORDER BY i.exchange;
"
```

Kiểm tra tổng nhanh:

```bash
docker exec gemtrade-postgres-1 psql -U gemtrade -d gemtrade -c "
SELECT
  COUNT(*) AS listed_stocks_etfs,
  COUNT(r.symbol) AS seeded_today,
  COUNT(*) - COUNT(r.symbol) AS missing
FROM instruments i
LEFT JOIN reference_prices r
  ON r.symbol = i.symbol
 AND r.trading_date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
WHERE i.status = 'listed'
  AND i.kind IN ('stock', 'etf')
  AND i.exchange IN ('HOSE', 'HNX', 'UPCOM');
"
```

Nếu `missing > 0`, chạy bổ sung trước giờ mở cửa (lưu ý `seed-reference` chỉ nạp các mã còn thiếu và tự giãn theo hạn mức `secdef`):

```bash
cd data
uv run --env-file ../infra/.env gemtrade-data seed-reference
```

---

## 2. Tạo hai danh sách mã và khởi động với `REALTIME_INGEST_ARGS`

Tạo danh sách toàn thị trường (`ALL_SYMS`) và danh sách dự phòng ưu tiên (`HOSE_SYMS`) bằng lệnh `gemtrade-data universe` (tự động kiểm trần 10 kết nối × 200 cặp và in `<n> symbols, <k> connections` ra `stderr`):

```bash
ALL_SYMS=$(cd data && uv run --env-file ../infra/.env gemtrade-data universe --exchanges HOSE,HNX,UPCOM)
HOSE_SYMS=$(cd data && uv run --env-file ../infra/.env gemtrade-data universe --exchanges HOSE)
```

Kỳ vọng trên `stderr`:
- `ALL_SYMS`: khoảng `1549 symbols, 8 connections` (4 chỉ số + 4 HĐTL `41I1%` + 434 HOSE + 299 HNX + 808 UPCoM + 4 kênh phiên = 1.553 cặp ≤ 2.000).
- `HOSE_SYMS`: khoảng `442 symbols, 3 connections` (giữ chu kỳ `rest_poll` quanh ~226 s/vòng thay vì ~796 s/vòng).

Khởi động (hoặc dựng lại) stack realtime trước **08:30 giờ VN** (trước phiên ATO phái sinh 08:45):

```bash
REALTIME_INGEST_ARGS="--primary dnse --standby rest_poll --symbols ${ALL_SYMS} --standby-symbols ${HOSE_SYMS} --session auto" \
pnpm realtime:up
```

Kiểm tra nhanh log khởi động của `ingestor`:

```bash
docker logs gemtrade-ingestor-1 --tail 50
```

Xác nhận thấy:
- `ingest: seed-reference skipped for <n> symbols outside --standby-symbols; the 06:00 job covers them` (với `<n>` là số mã HNX + UPCoM).
- Đúng 8 dòng `dnse stream subscribed <m> symbols, <c> channels` (tổng cặp mỗi shard ≤ 200).
- Không có `dnse stream error` hay `DNSE stream rejected auth`.

---

## 3. Danh sách đo lúc 09:15, 10:00, 14:45 giờ VN

Chạy 5 kiểm tra dưới đây tại cả 3 mốc giờ VN và điền kết quả vào bảng cuối mục.

### (a) Số kết nối DNSE (shards) và trạng thái kết nối

```bash
docker logs gemtrade-ingestor-1 2>&1 | grep -E "dnse stream subscribed|connection lost|dnse stream error|rolling over|source switch"
```

Ghi nhận riêng số lần `connection lost` theo từng shard và kiểm tra có xuất hiện `source switch` hay không: khi chỉ 1/8 shard rớt kết nối, 7 shard còn lại vẫn gọi `FailoverController.on_message` nên `ingestor` thường **không** failover sang `rest_poll` — các mã trên shard bị rớt sẽ im lặng cho tới khi shard đó tự nối lại và chạy `_backfill`.

### (b) Số mã có tick theo sàn (`HOSE`, `HNX`, `UPCOM`)

Đếm từ `ohlcv_1m` trong ngày VN hiện tại:

```bash
docker exec gemtrade-postgres-1 psql -U gemtrade -d gemtrade -c "
SELECT
  i.exchange,
  COUNT(DISTINCT m.symbol) AS active_symbols,
  COUNT(*) AS bars_1m,
  SUM(m.volume) AS total_vol_1m
FROM ohlcv_1m m
JOIN instruments i ON i.symbol = m.symbol
WHERE (m.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
    = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
  AND i.kind IN ('stock', 'etf')
GROUP BY i.exchange
ORDER BY i.exchange;
"
```

Kiểm tra nhanh số khóa `quote:*` đang có trong Valkey:

```bash
docker exec gemtrade-valkey-1 valkey-cli --scan --pattern 'quote:*' | wc -l
```

### (c) `XPENDING` và `lag` của `processor` trên `md:ticks`

```bash
docker exec gemtrade-valkey-1 valkey-cli XINFO GROUPS md:ticks
docker exec gemtrade-valkey-1 valkey-cli XPENDING md:ticks processor
docker exec gemtrade-valkey-1 valkey-cli XREVRANGE md:ticks + - COUNT 1
```

Cách tính độ trễ thời gian (giây): lấy phần millisecond trước dấu `-` của entry mới nhất từ `XREVRANGE md:ticks + - COUNT 1` trừ phần millisecond trong `last-delivered-id` của group `processor` (từ `XINFO GROUPS md:ticks`), chia cho 1000.

### (d) Bộ nhớ Valkey (`used_memory`) và độ dài stream

```bash
docker exec gemtrade-valkey-1 valkey-cli INFO memory | grep -E '^(used_memory|used_memory_human|used_memory_rss_human|maxmemory|maxmemory_human):'
docker exec gemtrade-valkey-1 valkey-cli XLEN md:ticks
```

### (e) Request REST `trades` đã dùng / cảnh báo hạn mức

`RequestBudget` đếm trong bộ nhớ tiến trình `ingestor` (`TRADES_HOURLY_LIMIT = 10_000`, `TRADES_DAILY_LIMIT = 100_000`, `POLL_SHARE = 0.7`), chưa xuất metric Prometheus trước P8. Kiểm tra log `ingestor` để phát hiện tiêu tốn bất thường, chạm ngân sách hoặc failover:

```bash
docker logs gemtrade-ingestor-1 2>&1 | grep -E "budget is spent|budget spent mid-page|gap stays open|source switch|rest_poll failed|connection lost"
```

Ước lượng mức dùng bình thường trong 1 giờ khi không mất kết nối: `rest_poll` thăm dò ~438 mã HOSE/HĐTL mỗi ~226 s (≈ 16 vòng/giờ ≈ ~7.000 request/giờ, đúng trần `POLL_SHARE` 70%); mỗi lần reconnect toàn bộ 8 shard gọi thêm ~1.545 request `_backfill`.

### Bảng ghi nhận phiên thử

| Mốc (VN) | Số kết nối (`subscribed`) | Mã có tick (`HOSE` / `HNX` / `UPCOM`) | `processor` `pending` / `lag` (s) | Valkey `used_memory` | Log budget / reconnect / failover |
|---|---|---|---|---|---|
| 09:15 | | | | | |
| 10:00 | | | | | |
| 14:45 | | | | | |

---

## 4. Tiêu chí dừng (abort)

Dừng thử nghiệm và thực hiện **mục 5 (lùi về HOSE)** ngay nếu gặp **bất kỳ** điều kiện nào sau đây:

1. **Độ trễ `processor` > 60 giây** kéo dài liên tục **5 phút** (đo qua `XINFO GROUPS md:ticks` / `XPENDING md:ticks processor`).
2. **Valkey `used_memory` > 220 MB** (tiến sát trần `maxmemory 256mb` với chính sách `noeviction`; vượt trần sẽ gây `OOM` / `BusFullError`).
3. **DNSE từ chối đăng ký** (xuất hiện `dnse stream error`, `DNSE stream rejected auth`, hoặc các shard bị ngắt kết nối liên tục ngay sau `subscribe`).

---

## 5. Lùi về HOSE (rollback)

Khi chạm tiêu chí dừng hoặc cần trở lại cấu hình HOSE-only: **giữ nguyên bản code/image đã nâng cấp** ở mục 0 (không quay về `.worktrees/main-live`), chỉ bỏ `--standby-symbols`, sinh lại danh sách chỉ có `HOSE` (vẫn gồm chỉ số và HĐTL `41I1%`), rồi dựng lại `ingestor`:

```bash
HOSE_SYMS=$(cd data && uv run --env-file ../infra/.env gemtrade-data universe --exchanges HOSE)

REALTIME_INGEST_ARGS="--primary dnse --standby rest_poll --symbols ${HOSE_SYMS} --session auto" \
docker compose -f infra/docker-compose.yml --profile realtime up -d --force-recreate ingestor
```

Xác nhận sau rollback:

```bash
docker logs gemtrade-ingestor-1 --tail 30
```

Kỳ vọng chỉ còn 3 shard `dnse stream subscribed`, không còn dòng `seed-reference skipped`, và `processor` xả hết `lag`.

---

## 6. Kiểm tra sau phiên (sau 16:00 giờ VN)

Chạy sau khi `nightly_eod` (`refresh-daily`) đã cập nhật `ohlcv_1d` cho ngày giao dịch hôm nay.

### (a) Đối chiếu tổng khối lượng `ohlcv_1m` với `ohlcv_1d` theo sàn

```bash
docker exec gemtrade-postgres-1 psql -U gemtrade -d gemtrade -c "
WITH today AS (
  SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d
),
m1 AS (
  SELECT symbol, SUM(volume) AS vol_1m
  FROM ohlcv_1m, today
  WHERE (ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = today.d
  GROUP BY symbol
),
d1 AS (
  SELECT symbol, volume AS vol_1d
  FROM ohlcv_1d, today
  WHERE date = today.d
)
SELECT
  i.exchange,
  COUNT(d1.symbol) AS symbols_in_1d,
  COUNT(m1.symbol) AS symbols_in_1m,
  COALESCE(SUM(m1.vol_1m), 0) AS total_vol_1m,
  COALESCE(SUM(d1.vol_1d), 0) AS total_vol_1d,
  ROUND(
    100.0 * COALESCE(SUM(m1.vol_1m), 0) / NULLIF(SUM(d1.vol_1d), 0),
    2
  ) AS pct_1m_vs_1d
FROM instruments i
LEFT JOIN d1 ON d1.symbol = i.symbol
LEFT JOIN m1 ON m1.symbol = i.symbol
WHERE i.status = 'listed'
  AND i.kind IN ('stock', 'etf')
  AND i.exchange IN ('HOSE', 'HNX', 'UPCOM')
GROUP BY i.exchange
ORDER BY i.exchange;
"
```

Ghi nhận tỷ lệ `pct_1m_vs_1d` theo từng sàn (lưu ý `ohlcv_1d` có thể gồm giao dịch thỏa thuận tùy dữ liệu DNSE, trong khi `ohlcv_1m` chỉ tổng hợp khớp lệnh liên tục/định kỳ từ `tick_extra`).

### (b) Xác nhận pha phiên HNX và UPCoM

Kiểm tra trạng thái pha trong `sys:state` (lúc 14:45–15:05 VN) và log sự kiện phiên:

```bash
docker exec gemtrade-valkey-1 valkey-cli HGETALL sys:state
docker logs gemtrade-ingestor-1 2>&1 | grep -iE "session|phase|STX|UPX|HNX|UPCOM" | tail -n 40
```

> **Lưu ý về pha PLO của HNX (14:45–15:00):** Theo ánh xạ hiện tại trong `dnse_messages.py` (`SESSION_PHASES`, `TRADING_SESSION_PHASES`) và bộ lọc hậu đóng cửa trong `session_hours.py` (`POST_CLOSE_GUARD_TIME`), phiên PLO (14:45–15:00) của HNX đang được map thành `CONT` lúc 14:55. **Chỉ ghi lại quan sát thực tế** (pha nào xuất hiện ở `phase:HNX`, `phase:UPCOM` và thời điểm nào) vào báo cáo phiên thử — **không sửa code ánh xạ pha trong phạm vi nhánh này**.
