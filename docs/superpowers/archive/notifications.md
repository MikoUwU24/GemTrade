# Notifications & Alerts UI — Multi-Channel Delivery (merged spec + plan)

**Status:** Shipped 2026-12-06 (PR #20, merge `906e0b6`; implemented 2026-12-06, S8 Plan N: `P5.4–P5.6`, `F-11` ✅, `F-12` ✅, `F-13` 🟡, `BR-70…74` ✅). Verify against `db/migrations/20270308000002_notification_delivery.sql`, `packages/contracts/src/notifications.ts`, `packages/notification-store/src/`, `packages/mailer/src/`, `apps/api/src/notifications/routes.ts`, `apps/worker/src/notifier/`, `apps/worker/src/matcher/fill-notification.ts`, and `apps/web/src/{notifications,pages/notifications,pages/alerts,pages/account/NotificationSettings.tsx}` before relying on it.

**Source files merged:** `docs/superpowers/plans/2026-12-05-s8-notifications.md`, `docs/superpowers/plans/2026-12-05-s8-review.md` (R1, R2, R5, R6, R10, R11–R14).

## Scope

- **Implements:** `P5.4` (delivery schema, preferences, quiet hours, `notifier` worker dispatch), `P5.5` (shared `@gemtrade/mailer`, email templates/digests/retries, `order_filled` producer, Telegram via `grammy`, Web Push via `web-push`), `P5.6` (web `NotificationBell`, `/notifications`, `NotificationSettings`, `/alerts`, `SymbolPage` shortcut, Playwright E2E), `F-11` (✅ with web UI), `F-12` (✅), `F-13` (🟡 — code & DB/fake tests complete; live Telegram Bot API and real browser push service not exercised in CI), `BR-02` (✅ email-verification gate now complete), `BR-70…74` (✅).
- **Out of scope / deferred:** `screens` and `competition` notification categories (no producers yet); RFC 8058 POST-based unsubscribe confirmation (`R7`); publishing `email_limit_reached` onto Valkey `user:{id}` (`R8`).

## Goal

Every in-app notification in `notifications` is fanned out to enabled external channels (`email`, `telegram`, `push`) according to per-category preferences, VN quiet hours, burst email digests, and daily email caps, while users inspect alerts/notifications via the header bell, `/notifications`, `/account` settings, and `/alerts`.

## Decisions locked

| # | Decision | Rationale | Cost if wrong / notes |
|---|---|---|---|
| Plan R1 | Single `CATEGORY_OF` mapping in `@gemtrade/contracts`: `alert_* → alerts`, `order_filled → orders`, `margin_* → margin`, `futures_settled → expiry`, `email_limit_reached → system`. | One source of truth shared by planner, worker, API, and web. | None. |
| Plan R2 | In-app always on; email defaults on iff `email_verified_at IS NOT NULL`; telegram/push default off until connected, then on for all categories. `notification_preferences` stores only overrides differing from defaults. | Prevents sending email to unverified accounts (BR-02) and avoids cluttering DB with default rows. | None. |
| Plan R3 | Quiet hours default enabled `22:00–07:00` VN (`Asia/Ho_Chi_Minh`, UTC+7), supporting midnight-crossing and same-day windows; `margin` bypasses quiet hours; multiple quiet-deferred deliveries for `(user, channel)` coalesce into one digest at quiet-end. | Protects sleep without delaying urgent margin warnings/liquidations (BR-71). | None. |
| Plan R4 | Normal emails schedule at `now + 60 s`; `> 3` email deliveries created within 5 minutes coalesce into 1 digest (`digest_id` shared); `≤ 3` send individually. Telegram/Push have no 60 s delay. | Prevents inbox floods during alert bursts (BR-72). | None. |
| Plan R5 | Daily cap `EMAIL_DAILY_CAP = 20` per user per VN day (each digest counts as 1 via `COUNT(DISTINCT COALESCE(digest_id, id))`); counts `status IN ('pending', 'sending', 'sent')` (review R2) so bursts across 2 s poll ticks cannot exceed 20. Exceeding creates one `email_limit_reached` per VN day (`dedupe_key = email-limit:{YYYY-MM-DD}`) which never emails itself. | Enforces BR-73 even before the 60 s email delay elapses. | Conservative if 4 pending emails later collapse into 1 digest. |
| Plan R6 | Transient errors retry with `[1, 2, 5, 15, 30]` min backoff on attempts 1..5, then `dead`. Permanent errors (SMTP 5xx, Telegram 403 blocked, Web Push 404/410) mark `dead` immediately and unlink the dead channel/subscription (BR-74). | Avoids pointless retries and cleans up revoked endpoints. | None. |
| Plan R7 | Claim deliveries `status = 'sending'` + `scheduled_at = now` inside a transaction (`FOR UPDATE OF nd SKIP LOCKED`) before sending; `recoverStaleSending` resets rows stuck in `'sending'` ≥ 5 min back to `'pending'`. | Reasonable at-least-once delivery without extra schema columns; dispatch sets `dispatched_at` atomically so deliveries are never duplicated. | May resend once after a mid-send crash (accepted, documented in SRS). |
| Plan R8 | Every email includes public `GET /api/v1/notifications/unsubscribe?token=` signed with HMAC-SHA256 (`NOTIFY_LINK_SECRET` ≥ 32 chars, timing-safe compare), disabling email for `(userId, category)` and returning Vietnamese HTML. | One-click opt-out without requiring login. | Review R7 notes future hardening to GET confirmation + POST / RFC 8058. |
| Plan R9 | Extract `Mailer` + `createSmtpMailer` into workspace package `@gemtrade/mailer` (`packages/mailer`) shared by `apps/api` and `apps/worker`. | Keeps auth/reset emails and notification emails on one transport without duplication. | None. |
| Plan R10 | Web tasks (7–8) waited until `feat/ui-redesign` merged into `origin/main` (`62a24e5`) and `feat/s8` rebased onto `main`. | Avoided throwaway UI work and merge conflicts on `AppHeader`/theme tokens. | None. |
| Impl R11 | Review R1 & R10: `20270308000002_notification_delivery.sql` backfills `dispatched_at = created_at` for pre-existing S7 notifications in `migrate:up`, deletes `order_filled`/`email_limit_reached` before restoring `CHECK` in `migrate:down`, and `dispatchOne` skips notifications older than 24 h (`MAX_DISPATCH_AGE_MS`). | Prevents historical notification email floods on first `notifier` startup or after prolonged worker downtime. | None. |
| Impl R12 | Review R6: `claimDueDeliveries` re-checks `notification_preferences` (`enabled = false`) and marks disabled deliveries `status = 'skipped'` instead of sending. | Respects overnight unsubscribes before quiet hours end at 07:00 VN. | None. |
| Impl R13 | `web-push` (`MPL-2.0`) added to `license-exceptions.json` alongside `certifi` (weak file-level copyleft, unmodified library; not GPL/AGPL/SSPL/Commons Clause); `httpsUrlSchema` (`z.url({ protocol: /^https$/ })`) enforced on push subscription endpoints to prevent SSRF. | Required by Plan N (`web-push` named in spec) while maintaining license and security gates. | Swap to custom RFC-8291 sender if strict MIT-only policy is ever required. |

## Architecture & file map

- **Schema (`db/migrations/20270308000002_notification_delivery.sql`, `packages/db/src/schema.ts`):** Expands `notifications.type` (`order_filled`, `email_limit_reached`), adds `dispatched_at` + partial index + backfill, and creates `notification_preferences`, `notification_settings`, `notification_deliveries`, `telegram_links`, `telegram_chats`, `push_subscriptions`.
- **Contracts (`packages/contracts/src/notifications.ts`):** `NOTIFICATION_CATEGORIES`, `NOTIFICATION_CHANNELS`, `CATEGORY_OF`, `notificationSettingsSchema`, `notificationSettingsUpdateSchema`, `unreadCountSchema`, `telegramLinkResponseSchema`, `pushKeyResponseSchema`, `pushSubscribeRequestSchema` (HTTPS-only), `pushUnsubscribeRequestSchema`.
- **Store (`packages/notification-store/src/`):** `read-state.ts` (`countUnread`, `markRead`, `markAllRead`), `settings.ts` (`loadSettings`, `saveSettings`, `disableEmailCategory`), `unsubscribe.ts` (`signUnsubscribe`, `verifyUnsubscribe`), `plan.ts` (`planDeliveries`, `nextQuietEnd`, `EMAIL_DAILY_CAP`), `telegram.ts`, `push.ts`.
- **Mailer (`packages/mailer/src/`):** Shared `Mailer`, `MailMessage`, `createSmtpMailer`.
- **API (`apps/api/src/notifications/routes.ts`, `config.ts`):** Inbox/read/settings/unsubscribe/Telegram/Push routes; `NOTIFY_LINK_SECRET` required at startup (≥ 32 chars); optional `TELEGRAM_BOT_USERNAME`, `VAPID_PUBLIC_KEY`.
- **Worker (`apps/worker/src/notifier/`, `matcher/fill-notification.ts`, `config.ts`, `main.ts`):** Role `notifier` (`dispatchPending`, `sendDue`, `email-templates.ts`, `telegram.ts` with `grammy`, `push.ts` with `web-push`, `startNotifierLoop`); `recordOrderFilledNotification` inside fill transactions (`apply-bar-fill.ts`, `apply-futures-fill.ts`, `market-order.ts`) + post-commit `publishUserNotification`.
- **Web (`apps/web/src/notifications/`, `pages/notifications/`, `pages/alerts/`, `pages/account/NotificationSettings.tsx`, `public/sw.js`):** `NotificationBell`, `NotificationList`, `use-notifications.ts`, `notification-text.ts`, `use-push.ts` (`PushError`), `NotificationsPage`, `NotificationSettings`, `AlertsPage`, `AlertForm`, `alert-form.ts`, `e2e/alerts.spec.ts`.

## Verification evidence

- **Mailpit smoke (Task 5):** Delivered `Cảnh báo FPT: Giá >= 130.000` to `smoke+plan-n@example.test` via `smtp://127.0.0.1:1025` (Mailpit API ID `5HwENDE74xEjGYK8WbHWcq`).
- **Playwright E2E (Task 8):** `apps/web/e2e/alerts.spec.ts` (create alert on `FPT` → visible in `/alerts` → pause) 1/1 PASS (15.9 s).
- **Live external channels (`F-13`):** Telegram Bot API and browser Push service are verified with fakes + Postgres DB tests (`telegram.db.test.ts`, `push.db.test.ts`); real external delivery remains untested in CI (`🟡`).

## Key gotchas

- **`NOTIFY_LINK_SECRET` is mandatory:** API and worker `notifier` refuse to start if missing or `< 32` chars; Playwright configs and integration tests pass a test secret explicitly.
- **Quiet-deferred detection:** `send.ts` compares `originalScheduledAt` against `nd.created_at` (`deliveryCreatedAt`) with `attempts === 0` (NOT `notifications.created_at`), preventing poll lag from turning normal emails into digests.
- **Liquidation emits both notifications:** Forced futures liquidation emits both `margin_liquidation` and `order_filled` (`risk-check.db.test.ts` asserts both).
- **Unsaved settings draft:** `NotificationSettings.tsx` derives `current = draft ?? serverSnapshot` (no refetch-clobbering `useEffect`) and clears `draft` on save or channel link/unlink.
- **Telegram bot isolation & single poller (R11):** `startTelegramBot` runs inside `runTelegramBotSafely` so startup/polling failures (401 invalid token, 409 conflict, network error) log an error and never tear down `matcher`, `eod`, or `notifier`. Only one process should poll per `TELEGRAM_BOT_TOKEN` (a second poller triggers HTTP 409).
- **Telegram `/start` private chat only (R13):** `handleTelegramStart` rejects non-private chats (`chat.type !== "private"`) without consuming the one-time link code, preventing personal alerts from leaking into group chats.
- **Web Push logout cleanup (R12):** `authApi.logout` best-effort calls `DELETE /notification-channels/push` with the active browser subscription endpoint and `subscription.unsubscribe()` before `POST /auth/logout` so subsequent users on a shared browser do not receive the prior user's push alerts.
- **VAPID all-or-nothing config (R14):** Both `api` (`loadConfig`) and `worker` (`loadWorkerConfig`) require `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` to be all set or all unset; partial configuration fails fast at startup.
