# 05. Tài khoản và watchlist

Mã nguồn: `apps/api/src/auth/`, `apps/api/src/watchlist/`, `apps/api/src/mail/`, `packages/contracts/src/{auth,watchlist}.ts`; giao diện: `apps/web/src/{auth,pages/auth,pages/account,watchlist}/`. Route và mã lỗi: [04](04-api-and-contracts.md). BR định nghĩa ở [`../business-spec.md`](../business-spec.md); trạng thái và test ở [`../traceability.md`](../traceability.md).

## 1. Luồng auth

| Luồng | Diễn biến (code) |
|---|---|
| Đăng ký | Validate body (`registerBodySchema`: email chữ thường, mật khẩu 10–128 ký tự, nickname 3–30, `acceptTerms` phải `true`); `checkPasswordPolicy`; băm Argon2id (`memoryCost 19456`, `timeCost 2`, `parallelism 1`, `@node-rs/argon2`); `insertUser` (xung đột email → `EMAIL_TAKEN`); phát token `verify_email` (hiệu lực 24 giờ) và gửi mail qua `Mailer`; lỗi gửi mail không huỷ tài khoản, trả `verificationEmail: "failed"`. Không tự đăng nhập |
| Xác thực email | `POST /verify-email {token}`: `checkOneTimeToken` rồi trong một giao dịch `consumeOneTimeToken` + `markEmailVerified`. Token lưu dạng sha256; dùng một lần, đua nhau thì bên thua nhận `TOKEN_USED` |
| Gửi lại | `POST /resend-verification`: cần phiên; `SET resend_verify:{userId} NX EX 60`, trùng trong 60 s → `RESEND_TOO_SOON` |
| Đăng nhập | `reserveAttempt` trước khi kiểm mật khẩu; tài khoản không tồn tại hoặc đã xoá vẫn băm với `DUMMY_PASSWORD_HASH` để thời gian như nhau; sai → `INVALID_CREDENTIALS`; đúng → `clearAttempts`, xoá phiên cũ của cookie đang giữ, tạo phiên mới (`user_agent` cắt 512 ký tự, `ip`), đặt cookie `gt_session`. Người chưa xác thực email vẫn đăng nhập được (quyền Khách) |
| Đăng xuất | Xoá hàng phiên hiện tại và cookie; luôn 204 |
| Quên mật khẩu | `POST /forgot-password`: luôn 204; tra cứu và gửi mail chạy nền (fire-and-forget) để thời gian phản hồi không lộ email tồn tại; token `reset_password` hiệu lực 1 giờ |
| Đặt lại mật khẩu | Một giao dịch: dùng token, đổi mật khẩu, đánh dấu email đã xác thực (nhận được mail là chứng minh hộp thư), xoá mọi phiên; xoá cookie |
| Hồ sơ | `GET /me`; `PATCH /me` đổi nickname (cửa sổ 30 ngày) |
| Phiên | `GET /sessions` (ẩn phiên quá 30 ngày không hoạt động), `DELETE /sessions/:id` (chỉ phiên của chính mình) |
| Xoá tài khoản | `DELETE /account {password}`: khoá thử sai bằng `delete_fail:{userId}`; đúng → `markUserDeleted` (`deleted_at`) và xoá mọi phiên trong một giao dịch; xoá cứng sau 7 ngày bởi job worker `purge-deleted-users` (Dagster `account_purge_schedule`, 03:30 VN mỗi ngày) |

Mail (`mail/templates.ts`): link `{APP_ORIGIN}/verify-email?token=` và `{APP_ORIGIN}/reset-password?token=`, chân thư nhắc điều khoản; gửi qua SMTP (`mail/smtp-mailer.ts`, `SMTP_URL`), dev xem ở Mailpit `127.0.0.1:8025`.

## 2. Luật nghiệp vụ và nơi thi hành

| BR | Luật | Thi hành tại |
|---|---|---|
| BR-01 | Email duy nhất không phân biệt hoa thường; mật khẩu ≥ 10 ký tự, không nằm trong danh sách phổ biến | `packages/contracts/src/auth.ts` (email chữ thường, `PASSWORD_MIN_LENGTH`), `apps/api/src/auth/password.ts` (`checkPasswordPolicy`; danh sách `common-passwords.txt`, 9.184 dòng), `apps/api/src/auth/queries.ts` (`insertUser`), migration `20261221000003_users_email_unique_active.sql` (unique `lower(email)` khi chưa xoá) |
| BR-02 | Chưa xác thực email chỉ có quyền Khách | `apps/api/src/auth/session.ts` (`requireVerifiedUser`, gắn vào cả nhóm route watchlist), `apps/api/src/ws/gateway.ts` (`userId` chỉ khi `emailVerified`); web: `apps/web/src/components/VerifyEmailBanner.tsx`, `apps/web/src/watchlist/SymbolWatchlist.tsx` |
| BR-03 | Sai 5 lần/15 phút khoá tạm theo email + IP | `apps/api/src/auth/login-limiter.ts` (`MAX_FAILED_ATTEMPTS = 5`, `LOCKOUT_SECONDS = 900`, khoá `login_fail:{email}:{ip}`, `ip` từ `createClientIpResolver` theo `TRUST_PROXY` (header proxy chỉ được tin khi peer socket là proxy trong danh sách, nên xoay `X-Forwarded-For` không né được khoá); `INCR` + `EXPIRE NX` trong một MULTI; lần thứ 5 làm mới TTL để khoá đủ 15 phút), `routes.ts` (`LOGIN_LOCKED`) |
| BR-04 | Phiên hết hạn sau 30 ngày không hoạt động; xem và đăng xuất từng thiết bị | `apps/api/src/auth/session-policy.ts` (`isSessionExpired`, `RETENTION_DAYS = 30`), `session.ts` (`resolveSession`), `routes.ts` (`/sessions`); web `apps/web/src/pages/account/SessionList.tsx` |
| BR-05 | Xoá tài khoản: xoá dữ liệu trong 7 ngày | `apps/api/src/auth/routes.ts` (`DELETE /account`), `apps/worker/src/eod/purge-deleted-users.ts` (job `purge-deleted-users`, `DELETED_ACCOUNT_RETENTION_DAYS = 7`; cascade qua FK; nội dung blog theo BR-214 ở `purge-blog.ts`), lịch Dagster `account_purge_schedule` 03:30 VN mỗi ngày. Kết quả mùa đã kết thúc giữ lại ẩn danh (`season_standings.user_id`/`account_id` NULL, API trả `DELETED_USER_NICKNAME` "Người dùng đã xóa") |
| BR-06 | Nickname đổi 1 lần/30 ngày | `apps/api/src/auth/session-policy.ts` (`canChangeNickname`), `routes.ts` (`PATCH /me`, `NICKNAME_CHANGE_TOO_SOON`); web `apps/web/src/pages/account/NicknameForm.tsx`. Email không trả ra ngoài ngoài `/me` của chính chủ |
| BR-07 | Đồng ý điều khoản | `packages/contracts/src/auth.ts` (`acceptTerms: z.literal(true)`), `users.terms_accepted_at`, `apps/api/src/mail/templates.ts` (`TERMS_FOOTER`) |
| BR-10 | ≤ 10 watchlist mỗi tài khoản, ≤ 100 mã mỗi watchlist | `packages/contracts/src/watchlist.ts` (`MAX_WATCHLISTS`, `MAX_WATCHLIST_SYMBOLS`), `apps/api/src/watchlist/queries.ts` (`createWatchlist` đếm dưới `FOR UPDATE` trên hàng `users`, vượt → `WATCHLIST_LIMIT`) |
| BR-11 | Đồng bộ ≤ 2 s giữa thiết bị, bản mới nhất thắng | `apps/api/src/watchlist/routes.ts` (`If-Match`/412 + `ETag`), `queries.ts` (`replaceWatchlist` so sánh-và-đặt theo `version`), `publish.ts` (`user:{id}`), `apps/api/src/ws/gateway.ts` (đẩy `evt`), `apps/web/src/watchlist/use-watchlists.ts` (làm mới truy vấn). Từ S13 cấu hình biểu đồ theo mã dùng cùng cơ chế (BR-113): `apps/api/src/chart-layouts/routes.ts` (`If-Match`/412 `CHART_LAYOUT_VERSION_CONFLICT` + `ETag`, sự kiện `chart_layout_changed`), `apps/web/src/pages/symbol/layout/use-chart-layout.ts` |
| BR-12 | Mã hết niêm yết hoặc đáo hạn được đánh dấu, không xoá | `apps/api/src/watchlist/queries.ts` (`tradable = instruments.status === "listed"`), `data/src/gemtrade_data/jobs/derivatives_catalog.py` (đặt `expired`/`delisted`) |

## 2a. Cài đặt cá nhân (`user_settings`, `apps/api/src/settings/routes.ts`)

Một dòng mỗi người (`user_id` PK, cascade theo `users`); không có dòng thì trả mặc định. Trường: `dashboard_layout` (F-16), `public_performance` (BR-96, mặc định `false`), `start_page` (BR-118, mặc định `dashboard`), từ S14 `board_columns jsonb NULL` (thứ tự và cột ẩn của bảng giá; `null` = mặc định) và `onboarding_done boolean NOT NULL DEFAULT false` (tour người mới, F-28). `PUT /me/settings` cần email đã xác thực, nhận từng trường riêng lẻ và chỉ ghi trường được gửi (`changedColumns`), nên lưu cột bảng giá hay đánh dấu xong tour không ghi đè lựa chọn công khai hiệu suất. Khách lưu cột bảng giá trong `localStorage` `gemtrade:board-columns`, không đồng bộ lên tài khoản khi đăng nhập.

## 3. Quy tắc watchlist (chi tiết)

- Mọi route sau hook `preValidation: requireVerifiedUser`, nên khách nhận 401/403 trước cả lỗi validate (400).
- Ghi (`POST`/`PUT`) nhận `{name, symbols}`: tên 1–50 ký tự (cắt khoảng trắng), mã viết hoa và **duy nhất**; mã không có trong `instruments` → `422 UNKNOWN_SYMBOL` liệt kê các mã đó.
- `PUT` thay cả tên và danh sách mã: tăng `version`, xoá rồi chèn lại `watchlist_items` với `position` theo thứ tự gửi lên. `If-Match` nhận `"3"` hoặc `3` (`IF_MATCH_PATTERN`); thiếu → 428, sai dạng → 400, lệch phiên bản → 412 kèm `currentVersion`. `DELETE` cùng cơ chế.
- Mỗi lần ghi thành công publish `{evt: "watchlist_changed", id, version}` lên `user:{userId}` (`PUBLISH_TIMEOUT_MS = 1000`). Lỗi Valkey chỉ log cảnh báo, không làm hỏng request (ADR-12: trạng thái nằm ở DB, sự kiện chỉ là chuông).
- Danh sách trả về theo `created_at`, rồi `id`; item theo `position`. Watchlist là nguồn của nhóm `watchlist:{id}` ở `/quotes`.
- **Trộn mã VN và Mỹ (F-31, BR-196)**: mã Mỹ (`AAPL.US`, `BRK.B.US`) nằm cùng danh sách, vẫn tính vào giới hạn 10 × 100 (BR-10). Mỗi item trả thêm `market`, `currency`, `priceScale` (từ `instruments`) và, với mã Mỹ, `freshness` `{class, asOf}` đọc từ Valkey `fresh:{sym}` (`attachWatchlistFreshness` trong `apps/api/src/watchlist/routes.ts`, `readSymbolFreshness`); lỗi đọc Valkey chỉ log cảnh báo. Web ưu tiên `quote.freshness` trực tiếp hơn bản chụp (`apps/web/src/watchlist/WatchlistPanel.tsx`). Test: `apps/api/src/watchlist/routes.db.test.ts`, `apps/web/src/watchlist/WatchlistPanel.test.tsx`.

## 4. Phía web

- `apps/web/src/auth/use-me.ts`: `useMe` (khoá `["me"]`, `staleTime` 60 s), `refreshIdentity` xoá cache `["watchlists"]` và `["sessions"]`, rồi `useRefreshIdentity` gọi `WsClient.reconnect()` để bắt tay WS với cookie mới.
- Trang: `/login` (tham số `next` qua `safeNextPath`: chỉ đường dẫn cùng site), `/register`, `/verify-email?token=`, `/forgot-password`, `/reset-password?token=`, `/account` (bọc `RequireAuth`; có `SessionList`, `NicknameForm`, `DeleteAccountForm`).
- Watchlist trên `/symbol/$symbol` chỉ hiện với người đã xác thực (`SymbolWatchlist`); thêm mã bằng `AddToWatchlistButton` (tên mặc định `Danh sách 1` khi chưa có danh sách); `useSaveWatchlist` gắn `If-Match` bằng version trong cache và làm mới khi nhận 412; lưu dùng khoá mutation `["watchlists","save"]`.
- Test: `apps/api/src/auth/*.test.ts`, `routes.db.test.ts`; `apps/api/src/watchlist/routes.db.test.ts`; `apps/web/src/pages/auth/auth-pages.test.tsx`, `pages/account/AccountPage.test.tsx`, `watchlist/*.test.tsx`; e2e `apps/web/e2e/account.spec.ts`, `realtime.spec.ts`.
