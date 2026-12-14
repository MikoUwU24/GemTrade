# Accounts and watchlists — S4 (merged plan P2b)

**Status:** Code complete and reviewed on `feat/p2-s4` (2026-11-24; WebSocket side completed 2026-11-27 in `gateway-and-price-board.md`), PR #6 to `main` together with `realtime-pipeline.md` and `gateway-and-price-board.md`. Covers P2.7 and P2.8 of `docs/sprint-plan.md` (S4).
Verify against `apps/api/src/{auth,watchlist,mail}/`, `apps/web/src/{auth,watchlist,pages/auth,pages/account}/`, `db/migrations/202612210000*`, `packages/contracts/src/{auth,watchlist}.ts` before relying on this doc.

**Source files merged:** local plans `docs/superpowers/plans/2026-11-24-p2b-auth-watchlist.md`, `2026-11-24-s4-shared-interfaces.md` (the P2b names); the P2b ledger (task reviews, rulings, whole-branch review fix wave). Implements business-spec §3 (BR-01…07), §4 F-07 (BR-10…12) and technical-design §4.1/§4.2; follows ADR-12 (REST is the source of truth, `user:{id}` is only a bell).

## Scope

Home-grown auth (register, verify email, login, sessions, lockout, password reset, nickname, account deletion), a `Mailer` interface with a dev SMTP implementation (Mailpit), watchlists with optimistic versioning, and the web pages and watchlist side panel on the symbol page.

Out of scope: Google sign-in (OIDC, deferred to P8 with a real domain; the schema does not block `user_identities` or a nullable `password_hash`), a real mail provider (P5/P8), the gateway and live refetch (P2d).

## Decisions locked — auth

| Decision | Why |
|---|---|
| Passwords: Argon2id (`@node-rs/argon2`, 19,456 KiB, t=2, p=1); policy ≥ 10 chars and not on the common-password list (compared lowercase) | BR-01. The list is the SecLists NCSC 100k filtered to length ≥ 10 (9,183 entries): the 10k list lacks `password123` and has only 51 entries that pass the length rule. Loaded via `new URL(..., import.meta.url)`; the build copies the file to `dist`. |
| Session = 32-byte opaque token in cookie `gt_session` (HttpOnly, SameSite=Lax, `Secure` when `NODE_ENV=production`); DB keeps only `sha256` hex; sliding expiry 30 days from `last_seen_at` (updated at most once a minute) | BR-04. A DB leak does not leak sessions. |
| Email unique case-insensitively: stored lowercase, unique index `lower(email)` **partial on `deleted_at IS NULL`** (migration `20261221000003`) | A soft-deleted account must not block re-registration for the 7-day purge window. |
| One-time tokens in `auth_tokens` (`verify_email` 24 h, `reset_password` 1 h); reuse → 410 `TOKEN_USED`, expiry → 410 `TOKEN_EXPIRED`, used wins over expired | Used link is a clearer message than expired. |
| Reset-password sets `email_verified_at` (the link proved mailbox ownership) and signs out every session | Otherwise a user who never verified is stuck. |
| Login lockout: 5 failures in 15 min per `email + IP` → 429 `LOGIN_LOCKED`; counter `login_fail:{email}:{ip}` in Valkey (TTL 900 s), **reserved atomically before the password is verified** | Check-then-act let concurrent guesses beat the limit (review finding). Another IP is not locked. Wrong email and wrong password both return 401 `INVALID_CREDENTIALS`; an unknown email still verifies a dummy Argon2 hash (no timing leak). |
| `DELETE /auth/account` has its own attempt limiter (keyed by user id); a successful login ends the previous valid session of the same cookie | Without it the delete-account password prompt was a free guessing oracle. |
| Verification email failure at register does not fail the request: 201 `verificationEmail: "failed"`; `POST /auth/resend-verification` limited to 1 per 60 s (`resend_verify:{userId}`, 429 `RESEND_TOO_SOON`) | Mailpit down must not block sign-up. |
| `forgot-password` always 204; SMTP has connection/greeting timeouts | No email enumeration; a hung SMTP cannot hold the request. |
| CSRF: every POST/PUT/PATCH/DELETE must carry `Origin` equal to `APP_ORIGIN`, else 403 `ORIGIN_MISMATCH` (missing header too) | Browsers always send `Origin` on non-GET fetch. |
| `resolveSession(db, cookieHeader, now)` in `apps/api/src/auth/session.ts` rejects deleted users and expired sessions; `requireVerifiedUser` preHandler; an unverified user has Guest rights (403 `EMAIL_NOT_VERIFIED`) | Exported for the P2d gateway. |
| Delete account = set `deleted_at` and drop all sessions; `purgeDeletedUsers(db, now)` hard-deletes users deleted ≥ 7 days ago | BR-05. Since 2026-12-15 (`fix/backlog`) it lives in the worker as the internal job `purge-deleted-users`, scheduled daily at 03:30 VN (Dagster `account_purge_schedule`); it first deletes the user's standings in seasons that are not finished, and finished-season rows keep their rank with `user_id`/`account_id` set to NULL, shown as "Người dùng đã xóa" (migration `20270615000001`). |
| Nickname 3–30 chars, change at most once per 30 days (429 `NICKNAME_CHANGE_TOO_SOON`), email never returned by public endpoints; `acceptTerms: true` required, stored as `terms_accepted_at` | BR-06, BR-07. |
| Every time-dependent function takes `clock: () => Date` through `buildApp` deps (`redis`, `mailer`, `clock`, `appOrigin`) | TD-04; tests never use wall time. |
| Auth and watchlist schemas, including `userEventSchema`, are TS-only in `packages/contracts` (not in the JSON Schema/pydantic bundle) | Only TS code (API, gateway) produces or reads them. Add to the bundle if Python ever publishes. |

## Decisions locked — watchlists

| Decision | Why |
|---|---|
| ≤ 10 lists per user, ≤ 100 symbols per list (422 `WATCHLIST_LIMIT`; the 10-list limit holds under concurrency via `FOR UPDATE` on the users row) | BR-10. |
| `PUT /watchlists/:id` replaces name and ordered symbols; requires `If-Match` (quoted or bare int; missing → 428 `PRECONDITION_REQUIRED`); wrong version → 412 `WATCHLIST_VERSION_CONFLICT` with `currentVersion`; `ETag` returned. Update is `WHERE id AND version` in one transaction with the item rewrite | Two tabs editing the same list never silently overwrite. |
| Unknown symbol → 422 `UNKNOWN_SYMBOL` (validated before the 412 check); a symbol whose status is not `listed` stays in the list with `tradable: false` | BR-12. |
| After commit, `PUBLISH user:{id}` with `{evt:"watchlist_changed", id, version}`; failure is logged, REST still succeeds; publish has a 1 s timeout; the DELETE event carries the pre-delete version | ADR-12. ioredis keeps its offline queue (the login limiter tolerates brief reconnects), so a Valkey outage must not hang a request. |
| Web: watchlist panel on `/symbol/$symbol` only for verified users; with zero lists "+ Watchlist" creates "Danh sách 1"; 412 → refetch + toast "Danh sách đã được thay đổi ở nơi khác"; all watchlist actions are disabled while any save is pending (global, not per list) | A rapid double remove produced a false 412 toast in a single tab. Costs a little UX. |
| `invalidateWatchlists(queryClient)` is the hook P2d calls on `watchlist_changed`; `useWatchlists` refetches on window focus | |
| Extra "remove symbol" button in the panel (not in the plan) | Same `If-Match` path, tested, obviously needed. |

## Decisions locked — web and infra

| Decision | Why |
|---|---|
| `ApiClient.send(method, path, {body, headers}?)` with `credentials: 'same-origin'` | Repo `max-params` is 3. |
| react-hook-form + zodResolver with plain `TextField`, own `Toaster` (`role=status`), no shadcn `form`/sonner | Same behaviour, fewer vendored files. Forms reuse the contracts schemas. |
| `useMe` (key `['me']`): 401 → null, no retry; 5xx is an error state, not "signed out"; `RequireAuth` redirects to `/login?next=…` with a sanitised `next` (`safeNextPath`) | A server blip must not look like logout. |
| Compose service `mailpit` (`axllent/mailpit:v1.21`, SMTP 127.0.0.1:1025, UI 127.0.0.1:8025) is part of `pnpm db:up`; env `APP_ORIGIN`, `SMTP_URL`, `MAIL_FROM`, `VALKEY_URL` in `infra/.env.example` | Real provider later behind the same `Mailer`. |
| E2E (`apps/web/e2e/account.spec.ts`, local only): register → link from Mailpit → verify → login → create list → add FPT → reload → logout | Needs `pnpm db:up`, API with `APP_ORIGIN`, `VALKEY_URL`, `SMTP_URL`. |

## Not done / deferred

- **P8 deploy:** set `trustProxy` so the lockout sees the real client IP; rate limit `/register` and `/forgot-password`; production env defaults (`APP_ORIGIN`, `SECURE` cookie); schedule `purgeDeletedUsers` daily; `app.close()` does not await background forgot-password work; real mail provider; Google OIDC.
- **P2d must check `Origin` on the `/ws` upgrade** (cross-site WebSocket hijacking); the CSRF guard above covers only HTTP.
- Minors: email has no `.max(254)`; no index on `watchlist_items(symbol)`; DB allows a whitespace-only list name; `RETENTION_DAYS` shared by BR-04 and BR-06 (split); `verifyPassword` throws on a malformed hash; cookie `Max-Age` 400 d is not refreshed; delete limiter keyed by user id only (a stolen session can lock delete for 15 min); the down migration of `20261221000003` fails if duplicate emails exist; thin tests (publish on 412/422/404, POST-only outage test, EMAIL_TAKEN and RESEND_TOO_SOON UI, 412 UI does not assert the refreshed version on the next PUT); e2e email uses `Date.now()` only.

## Key gotchas

- Existing dev DB: run `pnpm db:migrate` for `20261221000001…3` (and later `20261222*`, `20261223*`); regenerate `db/schema.sql` from an empty DB, not the dev one (noise).
- Playwright `reuseExistingServer` may reuse an API started without `APP_ORIGIN`/`SMTP_URL`; stop old dev servers on :3001/:5173 first.
- `pnpm --filter @gemtrade/api test:db` needs Valkey (`TEST_VALKEY_URL`, DB 15); the script uses `--no-file-parallelism` because test files flush it.
- The session cookie is host-scoped: the web and API must share an origin in dev (Vite proxy) for `SameSite=Lax` to work.
