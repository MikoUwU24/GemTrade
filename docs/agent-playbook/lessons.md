# Checklist bài học (S4–S6) cho agent code và người viết plan

Đọc file này **trước Task 1** của mọi sprint, và dùng nó làm checklist khi tự review trước lúc bàn giao. Mỗi mục là một lỗi đã thật sự xảy ra trong repo (nguồn trong ngoặc). Mục nào không áp dụng cho task thì bỏ qua, nhưng không được bỏ qua vì "chắc là ổn".

Quy ước: **[agent]** là việc của agent code, **[plan]** là việc của người viết plan.

## A. Quy trình

- [ ] **[agent]** Mỗi task có một reviewer độc lập (subagent riêng, không phải agent vừa viết code). Trước khi bàn giao có một lượt review toàn nhánh. Tự kiểm không thay được review. (S6: 16 task làm liền mạch không review, lỗi task 3 lan tới task 16.)
- [ ] **[plan]** Chia sprint thành nhiều PR nhỏ (khoảng ≤ 5.000 dòng mỗi PR), mỗi PR một mảng: backend tiền, job, web. (S6: một khối 17.000 dòng.)
- [ ] **[agent]** Ledger ghi mỗi quyết định dạng `Ruling: <gì> — <vì sao> — <giá nếu sai>` và mỗi task kèm bằng chứng test (lệnh + kết quả đọc được).
- [ ] **[agent]** Không đánh ✅ một tiêu chí nghiệm thu (AT) khi bằng chứng chỉ chạy local, bị bỏ qua, hoặc cổng kiểm tra chưa được chứng minh. Dùng 🟡 và ghi lý do. (S6: cả 16 AT-S6 đánh ✅.)
- [ ] **[agent]** Bước kiểm tra live bị bỏ qua (thiếu `infra/.env`, không phải ngày giao dịch) ghi là **"chưa kiểm"**, không coi là xong.

## B. Test

- [ ] **[agent]** Mọi test quan trọng phải được **chứng minh có thể hỏng**: cố ý làm sai code (hoặc bỏ cơ chế đang được test) và thấy test đỏ, rồi ghi bằng chứng RED vào ledger hoặc commit message. (S5: test chống khớp trùng vẫn xanh khi gỡ cơ chế chống trùng. S6: property test kiểm tiền luôn đúng theo cách dựng.)
- [ ] **[agent]** Test dùng dữ liệu **đúng như người dùng nhập**: giá `44.500`, `1.300,0`, khối lượng `1.000` theo định dạng vi-VN; giờ VN (UTC+7). (S6: test gõ `44500` nên không bắt được lỗi `44.500` → 45 đồng.)
- [ ] **[agent]** Tên test phải khớp phép kiểm. Test tên "kiểm X" phải có assertion về X. (S6: test reset/429/P&L live không kiểm điều tên nói.)
- [ ] **[agent]** Không `sleep` cố định. Dùng `waitUntil` (poll, tối đa ~10 s). Trước khi publish pub/sub, chờ `PUBSUB NUMSUB <kênh> > 0`. (S5: CI chậm hơn máy, sự kiện bị mất trước khi worker subscribe.)
- [ ] **[agent]** Cô lập dữ liệu test:
  - Valkey db riêng cho mỗi bộ test: api 15, worker 14, E2E 13, tích hợp P3.8 là 12, test alert phía data là 11. Test api `FLUSHDB` db 15.
  - **Pub/sub dùng chung cho mọi db Valkey**: không chạy bất kỳ tiến trình live nào (api, worker, processor, ingestor) trong lúc chạy test, hoặc dùng tên kênh ngẫu nhiên; chọn db riêng vẫn nhận nhầm message pub/sub từ tiến trình live.
  - Mã, tài khoản, user riêng cho mỗi test; ngày giả lập riêng (năm 2030) để không đụng dữ liệu dev.
  - Dọn dữ liệu trong `finally`/`afterAll`, kể cả khi test hỏng. Không assert số đếm toàn cục.
  - (S5: api xóa Valkey của worker; S6: test data để lại 30 mã `S00`–`S29` làm hỏng test api.)
- [ ] **[agent]** TS `test:db` nhiều package chạy tuần tự: `pnpm --workspace-concurrency=1 --filter … test:db`. Các package dùng chung `gemtrade_test` và Valkey.

## C. Tiền, khóa và job

- [ ] **[agent]** Mọi kiểm tra tiền/ký quỹ/khối lượng phải tính cả **lệnh đang chờ cùng chiều**, không chỉ vị thế hiện có. (S6: đặt 3 lệnh đóng chồng nhau để lách ký quỹ.)
- [ ] **[agent]** Một nguồn sự thật cho mỗi phép tính (giá thị trường, biên độ, phí, ký quỹ): một hàm trong `trading-core`/`trading-store`, mọi nơi gọi chung. Web kiểm phía client bằng cách gọi lại hàm `trading-core`, không tự viết lại. (S6: đặt lệnh và màn hình tài khoản dùng hai giá khác nhau.)
- [ ] **[agent]** Job phải **idempotent** và an toàn khi **crash giữa chừng**: chạy lại cùng ngày không cộng trùng; sự kiện đang áp dở không bị ghi đè. Kiểm bằng sự tồn tại của journal, không chỉ bằng một cờ `applied_at`. (S6: đồng bộ 05:30 ghi đè sự kiện quyền đang áp dở.)
- [ ] **[agent]** Đọc nhiều bảng để đối soát trong **một snapshot** (`REPEATABLE READ`, read-only). (S6: đối soát báo lệch giả.)
- [ ] **[agent]** Một đồng hồ duy nhất (market clock được truyền vào; replay hay live). Không trộn `now()` của DB với đồng hồ truyền vào. (S6: thời gian chờ reset.)
- [ ] **[agent]** Mốc thời gian phải đúng nghiệp vụ: "5 phiên trước **ngày đáo hạn**", không phải trước ngày chạy job; kiểm tra sau theo **ngày GDKHQ**, không theo ngày áp. (S6: CW đáo hạn, post-check cổ tức.)
- [ ] **[agent]** Không default im lặng trên trạng thái không thể xảy ra (`?? 0`, `?? '0/1'`). Log rồi throw, hoặc bỏ qua có cảnh báo.
- [ ] **[agent]** Bỏ qua phải có log: một lệnh/mã thiếu dữ liệu thì log mức warn kèm id, không lặng lẽ bỏ qua.
- [ ] **[agent]** Tên job và tên asset Dagster phải **duy nhất trên toàn code location** (không được trùng tên giữa job và asset), và bộ test orchestration bắt buộc gọi `defs.get_repository_def().load_all_definitions()` để bắt lỗi tải code location ngay trong CI. (S6/S7: job `corporate_actions_sync` trùng tên asset làm Dagster không load được lịch chạy sáng.)

## D. Dữ liệu ngoài và thư viện

- [ ] **[agent]** Spike/kiểm chéo phải dùng **nguồn độc lập thật**. Nếu chỉ có một nguồn, ghi rõ là không có kiểm chéo. (S6: "nguồn thứ hai" vnstock thật ra gọi lại DNSE.)
- [ ] **[agent]** Trước khi thêm thư viện: kiểm giấy phép (MIT/Apache/BSD/ISC; cấm GPL/AGPL/SSPL/Commons Clause trong code chạy thật), mã nguồn mở hay đóng, có cần index riêng không (cấm index ưu tiên toàn cục), có chạy chung môi trường với secret không. (S6: vnstock là gói đóng, cài từ index riêng, chạy cùng key DNSE.)
- [ ] **[agent]** CI không bao giờ gọi API thật (DNSE, SSI, nguồn ngoài). Test dùng fixture thu sẵn; test gọi thật đánh dấu `live`.
- [ ] **[agent]** Không bao giờ giả định một nguồn dữ liệu bao phủ loại công cụ nào — luôn kiểm tra trực tiếp trong DB trước khi viết job phụ thuộc nó. (S7 Ruling 9: `ohlcv_1d` từ nguồn ngày không phủ HĐTL VN30, nên phải tổng hợp nến ngày phái sinh từ `ohlcv_1m`.)

## E. Cổng chất lượng

- [ ] **[agent]** Mỗi cổng (dependency-cruiser, knip, kiểm giấy phép, gitleaks, Semgrep, OSV) phải được **chứng minh báo lỗi** với một vi phạm cố ý trước khi tin kết quả xanh. (S6: dependency-cruiser không resolve được package, xanh mãi.)
- [ ] **[agent]** Mỗi waiver/exception có lý do và ngày hết hạn; không waive lỗ hổng của dependency chạy thật chỉ vì "nâng cấp sau". (S6: 20 cảnh báo `nodemailer`.)
- [ ] **[agent]** Baseline (knip) chỉ dành cho nợ cũ. Code mới của sprint không được đưa vào baseline; sửa luôn.
- [ ] **[agent]** Ngưỡng Stryker của `trading-core` không được hạ để qua CI. Điểm giảm thì thêm test.

## F. Web

- [ ] **[agent]** Nhập số theo vi-VN; hiển thị giá theo `priceScale` (phái sinh không nhân 10); thời gian hiển thị theo giờ VN.
- [ ] **[agent]** Hiển thị theo loại tài khoản/ngữ cảnh (cơ sở vs phái sinh): control nào chỉ cho một loại thì ẩn ở loại kia và server cũng phải từ chối nếu ruling yêu cầu.
- [ ] **[agent]** Lỗi API (422/409/429) map sang thông điệp tiếng Việt; không để promise bị reject mà không xử lý; thông báo lỗi đặt trong vùng `role="alert"`.
- [ ] **[agent]** Effect phải an toàn với React StrictMode (mount, cleanup, mount lại). (S4: WebSocket client đóng vĩnh viễn trong dev.)

## G. Môi trường máy dev

- [ ] **[agent]** Không bao giờ đụng compose project `infra` (cổng 5432/6379) hay cổng 5173. GemTrade là compose project `gemtrade` (Postgres 5433, Valkey 6380).
- [ ] **[agent]** Trước khi chạy test: kiểm không còn tiến trình GemTrade lạc (api, worker, processor của worktree khác). Chỉ tắt tiến trình mình đã bật hoặc đã được phép tắt.
- [ ] **[agent]** `pnpm db:migrate` ghi lại `db/schema.sql` kèm nhiễu chunk của TimescaleDB: revert. Chỉ sinh lại từ một DB rỗng vừa migrate.
- [ ] **[agent]** Không `git stash` (dùng chung giữa các worktree); không `git add -A`/`git add .`; commit theo đường dẫn cụ thể. Không bao giờ push.
- [ ] **[agent]** Không đọc, in, chép hay commit `infra/.env`.

## H. Tài liệu

- [ ] **[agent]** Mọi tên (bảng, hàm, cột, mã lỗi, khóa Valkey) viết trong srs/archive phải grep thấy trong code. (S6: srs và archive có 7 tên không tồn tại.)
- [ ] **[agent]** Số thứ tự ruling trong archive khớp với plan; ghi trạng thái cuối của từng ruling.
- [ ] **[agent]** Sự thật pháp lý/nghiệp vụ (giấy phép, thuế, phí) phải trích từ nguồn (business-spec, trang giấy phép), không suy đoán. (S6: ghi sai vnstock là GPLv3.)

## I. Cho người viết plan

- [ ] **[plan]** Ghi rõ định dạng nhập liệu và hiển thị (vi-VN, giờ VN, `priceScale`) và yêu cầu test dùng đúng định dạng đó.
- [ ] **[plan]** Với mỗi phép kiểm tiền: ghi rõ có tính lệnh đang chờ không, và trường hợp đóng/mở vị thế.
- [ ] **[plan]** Với mỗi job: ghi rõ hành vi khi chạy lại và khi crash giữa chừng, kèm test bắt buộc.
- [ ] **[plan]** Chỉ định hàm dùng chung cho mỗi phép tính xuất hiện ở nhiều nơi.
- [ ] **[plan]** Với spike: yêu cầu nguồn đối chiếu độc lập và bảng mẫu tối thiểu; nói trước làm gì khi không có.
- [ ] **[plan]** Phần Review Focus phải có test được giao cho task cụ thể.
