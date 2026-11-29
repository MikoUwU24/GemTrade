# Tài liệu GemTrade — chỉ mục

`docs/` chia theo lớp để không lẫn giữa **đích đến** (cái cần xây), **kế hoạch**, và **hiện trạng** (cái đang chạy). Mỗi chức năng đi một đường truy vết: `F-xx` → `BR-xx` → `Px.y` → srs/archive → test, ghi ở [`traceability.md`](traceability.md).

## 1. Bản đồ lớp

| Lớp | Tài liệu | Vai trò | Người đọc chính |
|---|---|---|---|
| Đích đến (spec) | [`business-spec.md`](business-spec.md) | **Cái gì & luật**: chức năng `F-xx`, luật nghiệp vụ `BR-xx`, hạn mức, rủi ro | Mọi vai trò, QA |
| Đích đến (spec) | [`architecture.md`](architecture.md) | Thiết kế hệ thống, luồng dữ liệu, SLO; **§16 bảng ADR** | Dev, reviewer |
| Đích đến (spec) | [`technical-design.md`](technical-design.md) | Lựa chọn kỹ thuật đã khoá `TD-xx`, thiết kế từng chức năng, §8 definition of done | Dev |
| Kế hoạch | [`sprint-plan.md`](sprint-plan.md) | Sprint, backlog `Px.y`, demo, tiêu chí nghiệm thu `AT-Sx-xx` | Người điều phối, QA |
| Hiện trạng theo module | [`srs/`](srs/README.md) | **Cái đang chạy**, chia theo module (dữ liệu, realtime, API, tài khoản, web), chỉ trạng thái hiện tại, luôn khớp code; đổi module nào thì sửa file srs đó trong cùng PR | Mọi agent, đầu mỗi task |
| Nhật ký theo đợt giao | [`superpowers/archive/`](superpowers/archive/README.md) | Nhật ký từng đợt: quyết định đã chốt, lệch so với kế hoạch, bẫy, số đo. **Code là nguồn sự thật**, grep kiểm tên trước khi tin | Mọi agent khi cần hiểu *vì sao* |
| Nghiên cứu | [`superpowers/notes/`](superpowers/notes/) | Spike, số đo, bằng chứng nguồn dữ liệu (DNSE, SSI, RAM) | Dev data |
| Quy trình agent | [`agent-playbook/`](agent-playbook/) | Checklist bài học S4–S6 (`lessons.md`) và mẫu prompt giao việc (`antigravity-prompt-template.md`) | Agent code, người viết plan |
| Làm việc cục bộ | `superpowers/specs/`, `superpowers/plans/` | Spec và plan có ngày, **gitignore**, gộp vào archive trước khi push | Chỉ người đang làm |
| Truy vết | [`traceability.md`](traceability.md) | Ma trận F/BR → trạng thái → archive → test → nơi thi hành | QA, reviewer, điều phối |

## 2. Quy tắc xung đột

- Tài liệu đích đến mô tả **điểm đến**; `srs/` (và code) mô tả **cái đang chạy**; archive là nhật ký theo đợt. Khi srs/archive khác code, **code thắng**; khi đích đến khác srs, spec là mục tiêu.
- Sau khi ship: cập nhật **file srs của mọi module đã đụng, archive và `traceability.md`**. Chỉ sửa tài liệu đích đến khi **mục tiêu** thay đổi, và ghi một dòng ghi chú có ngày (ví dụ BR-21 đổi sang giá điều chỉnh).
- Trạng thái ✅/🟡/⬜ chỉ có một nơi sống: `traceability.md`; `sprint-plan.md` ghi tiến độ hạng mục, không lặp lại trạng thái BR.

## 3. Thứ tự đọc bắt buộc theo vai trò

Luôn bắt đầu bằng [`CLAUDE.md`](../CLAUDE.md) và [`srs/README.md`](srs/README.md); mở thêm [`superpowers/archive/README.md`](superpowers/archive/README.md) khi cần lịch sử quyết định.

### A. Mặt phẳng dữ liệu (Python, `data/`)
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`srs/02-data-plane.md`](srs/02-data-plane.md), [`srs/03-realtime.md`](srs/03-realtime.md), [`srs/01-overview.md`](srs/01-overview.md); rồi archive `data-foundation.md`, `realtime-foundation.md`, `realtime-pipeline.md` nếu cần lịch sử
3. [`business-spec.md`](business-spec.md) §5 (lịch sử, chỉ báo) và các `BR` ở [`traceability.md`](traceability.md)
4. [`architecture.md`](architecture.md) §5 (luồng dữ liệu, §5.7 realtime) và §16 (ADR-10, 11, 14, 19)
5. [`technical-design.md`](technical-design.md) §3 (TD-01…04), §9 (spike)
6. [`superpowers/notes/`](superpowers/notes/) (nguồn DNSE/SSI, số đo)
7. [`sprint-plan.md`](sprint-plan.md) (backlog `P0`–`P2`)

### B. API (`apps/api`, `packages/contracts`, `packages/db`)
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`srs/04-api-and-contracts.md`](srs/04-api-and-contracts.md), [`srs/05-accounts-watchlists.md`](srs/05-accounts-watchlists.md); rồi archive `history-and-indicators.md`, `accounts-and-watchlists.md` nếu cần lịch sử
3. [`business-spec.md`](business-spec.md) §3 (F-01), §4 (F-07), §13 (hạn mức)
4. [`technical-design.md`](technical-design.md) §3 (TD-01, 02, 07, 09), §4 (thiết kế chức năng), §8
5. [`architecture.md`](architecture.md) §16 (ADR-12, 14) và mục API
6. `packages/contracts/src/market.ts` (`problemCodeSchema`) trước khi thêm mã lỗi
7. [`traceability.md`](traceability.md) (BR đã có test ở đâu)

### C. Web (`apps/web`)
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`srs/06-web.md`](srs/06-web.md), [`srs/04-api-and-contracts.md`](srs/04-api-and-contracts.md) (§5 WebSocket); rồi archive `charts-and-orchestration.md`, `accounts-and-watchlists.md` nếu cần lịch sử
3. [`business-spec.md`](business-spec.md) §4 (F-02, F-03, F-07: màu, bộ lọc, trạng thái phiên)
4. [`technical-design.md`](technical-design.md) §5 (Frontend), §8
5. [`architecture.md`](architecture.md) §16 (ADR-08, 12, 13)
6. `packages/contracts/` (schema DTO, frame WS) và `.claude/rules/50-react-solid.md`
7. [`sprint-plan.md`](sprint-plan.md) (tiêu chí `AT-S4-xx` cho phần UI)

### D. QA / review
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`srs/README.md`](srs/README.md) rồi file srs của module cần kiểm; [`superpowers/archive/README.md`](superpowers/archive/README.md) (đã ship gì, còn treo gì)
3. [`traceability.md`](traceability.md) (trạng thái, test, mục "Chưa có / còn treo")
4. [`business-spec.md`](business-spec.md) (luật `BR-xx` cần kiểm)
5. [`sprint-plan.md`](sprint-plan.md) (bảng `AT-Sx-xx` Given/When/Then)
6. [`technical-design.md`](technical-design.md) §8 (definition of done)
7. [`superpowers/notes/`](superpowers/notes/) (bằng chứng đo)

## 4. Quy ước mã

| Mã | Nghĩa | Nơi định nghĩa | Ví dụ |
|---|---|---|---|
| `F-xx` | Chức năng | `business-spec.md` §2 | `F-07` Watchlist |
| `BR-xx` | Luật nghiệp vụ (kiểm được) | `business-spec.md` §3–§12 | `BR-10` ≤10 watchlist, ≤100 mã |
| `TD-xx` | Quyết định kỹ thuật đã khoá | `technical-design.md` §3 | `TD-04` MarketClock |
| `ADR-xx` | Quyết định kiến trúc | `architecture.md` §16 | `ADR-12` state vs event |
| `Px.y` | Hạng mục backlog (task `y` của phase `x`) | `sprint-plan.md` | `P2.8` Watchlist có `version` |
| `AT-<sprint>-xx` | Tiêu chí nghiệm thu Given/When/Then | `sprint-plan.md`, dưới mỗi sprint | `AT-S4-03` |
| Mã lỗi problem+json | `<DOMAIN>_<OBJECT>_<REASON>` chữ hoa, gạch dưới | `packages/contracts/src/market.ts` (`problemCodeSchema`), phát từ `apps/api/src/problem.ts` | `WATCHLIST_VERSION_CONFLICT`, `NICKNAME_CHANGE_TOO_SOON`, `LOGIN_LOCKED` (mã cũ ngắn hơn; mã mới theo đủ ba phần) |
| Khoá Valkey | `<miền>:<đối tượng>[:<id>]`, chữ thường | archive `realtime-pipeline.md` | `md:ticks`, `quote:{sym}`, `sys:state`, `ingest:seq:{date}`, `user:{id}`, `login_fail:{email}:{ip}` |
| Migration | dbmate, `YYYYMMDDHHMMSS_<mô_tả_snake>.sql` trong `db/migrations/` | — | `20261221000002_watchlists.sql` |

**Mẫu ADR mới** (thêm một hàng vào bảng §16 và, nếu dài, một mục riêng):

```
ADR-xx — <tên quyết định>
Bối cảnh:  vấn đề, ràng buộc, các lựa chọn đã cân nhắc.
Quyết định: chọn gì, phạm vi áp dụng.
Hệ quả:    được gì, mất gì, việc phải làm tiếp; ngày và người chốt.
```

**Quy tắc truy vết:** commit, PR và archive doc phải **trích mã `F/BR/P`** mà chúng thi hành (ví dụ `feat(api): watchlist If-Match (P2.8, F-07, BR-10…12)`). Trước khi push, skill `archive-before-push` cập nhật file srs của module đã đụng, `traceability.md` và archive.
