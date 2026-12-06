# Security Hardening, Rate Limiting & Terms (merged spec + plan)

**Status:** Shipped on `main` (PR #34, 2026-12-08). `P8.5` (`BR-07` ✅, `P8.5` ✅, `BR-05` automated purge schedule 🟡) implemented on `feat/p8-ops-security` (2026-12-08, Rulings 13–14). Verify against the files in the Architecture / File Map and Security Audit Table below before relying on this doc.

**Source files merged:**
- `docs/superpowers/plans/2026-12-07-s10-overnight.md` Part E (`P8.5`, Rulings 13–14)

## Scope & Goal

1. **Tiered Valkey Token-Bucket Rate Limiting (`P8.5`, Ruling 13):** Atomic Lua token bucket in Valkey (`takeToken`) wired into Fastify via `registerRateLimit`, returning `429 RATE_LIMITED` (`application/problem+json`) + `Retry-After` header, and failing open with a warning log on Valkey errors.
2. **HTTP Response Hardening & Security Audit (`P8.5`, Ruling 14):** `onSend` hook setting `X-Content-Type-Options`, `Referrer-Policy`, and `X-Frame-Options` on every API response; automated tests for session cookie flags (`HttpOnly`, `SameSite=Lax`, `Secure` in production) and CSRF/Origin protection (`registerOriginGuard`); codebase-wide log audit across `apps/` and `packages/`.
3. **Terms of Service & Simulation Disclaimer (`BR-07`, Ruling 14):** Public `/terms` route (`TermsPage.tsx` with `TERMS_DISCLAIMER`), link from `RegisterPage.tsx` preserving `accept-terms` checkbox semantics, and site-wide `AppFooter.tsx`.
4. **Explicitly Deferred (`🟡`):** Scheduled `purgeDeletedUsers` execution / Decree 13 automated lifecycle (`BR-05`), production `TRUST_PROXY` Caddy IP/CIDR configuration (`P8.4`), and Google OIDC / production SMTP relay (`P8.4`).

## Decisions locked

| # | Ruling | Status |
|---|---|---|
| Ruling 13 | **Valkey token-bucket HTTP rate limit (`P8.5`):** `takeToken(redis, params)` executes a single atomic Lua script (`TOKEN_BUCKET_LUA` via `redis.eval`) using `HMGET` / refill / `HSET` / `PEXPIRE` so concurrent requests cannot race. `registerRateLimit` runs in two phases in `apps/api/src/app.ts`: `phase: "ip"` **before** `registerSessionResolver` (so IP-only floods never query Postgres `sessions`) and `phase: "userOrIp"` **after** `registerSessionResolver` (so `request.auth` is populated). `createClientIpResolver` validates `CF-Connecting-IP` via `net.isIP`, and `normalizeRateLimitIp` unwraps IPv4-mapped IPv6 (`::ffff:a.b.c.d`) and groups IPv6 by `/64` prefix. Enforces 5 tiers: `POST /api/v1/screener/run` & `POST /api/v1/screener/export.csv` (`30/min`, `user:{userId}` if authenticated else `ip:{clientIp}`), `POST /api/v1/accounts/:accountId/orders` (`10/s`, `user:{userId}` else `ip:{clientIp}`), `POST /api/v1/auth/login` (`10/min`, strictly `ip:{clientIp}` in dedicated `LOGIN_TIER` so credential stuffing is capped by IP without masking `login-limiter.ts` 5-failure `LOGIN_LOCKED`), `POST /api/v1/auth/register`, `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/resend-verification` (`5/min`, strictly `ip:{clientIp}`), and all other routes (`300/min`, strictly `ip:{clientIp}`). Existing `login-limiter.ts` (`login_fail:{email}:{ip}`) stays unchanged. Rejections return HTTP `429`, `code: "RATE_LIMITED"`, and `Retry-After: <retryAfterSeconds>` (`>= 1`). For fast fail-open on Valkey outage, `server.ts` supplies a dedicated `rateLimitRedis` client (`enableOfflineQueue: false`, `maxRetriesPerRequest: 0`), and `takeToken` short-circuits when `redis.status !== "ready"`, applies a 50 ms `eval` timeout, and throttles `warn` logs to once per 10 s per client (`suppressed` count). `AppOptions.rateLimit?: { readonly enabled?: boolean }` defaults to `true` (`server.ts` omits it so production always enforces rate limits). | Implemented (`packages/contracts/src/market.ts`, `apps/web/src/auth/error-messages.ts`, `apps/api/src/client-ip.ts`, `apps/api/src/rate-limit/{token-bucket,plugin}.ts`, `apps/api/src/{app,server}.ts`) |
| Ruling 14 | **Response hardening headers, cookie/CSRF tests, log audit & `/terms` (`BR-07`, `P8.5`):** `registerSecurityHeaders` (`onSend` hook in `apps/api/src/app.ts`) sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `X-Frame-Options: DENY` on all API responses (200, 403, 404, 500). `security-headers.test.ts` verifies those headers alongside `setSessionCookie` flags (`HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `secureCookies: true` / `NODE_ENV=production`) and `registerOriginGuard` (`403 ORIGIN_MISMATCH` on missing/mismatched `Origin` for `POST/PUT/PATCH/DELETE`). Log audit across `apps/` and `packages/` confirmed 0 leaks of emails, passwords, tokens, or raw request bodies. `TermsPage.tsx` (`/terms`), `AppFooter.tsx`, and `RegisterPage.tsx` implement public BR-07 terms navigation. | Implemented (`apps/api/src/app.ts`, `apps/api/src/security-headers.test.ts`, `apps/web/src/pages/terms/TermsPage.tsx`, `apps/web/src/components/AppFooter.tsx`, `apps/web/src/pages/auth/RegisterPage.tsx`, `apps/web/src/router.tsx`) |

## Security Audit Table

| Item | Status | Evidence (`file:test` / check) |
|---|---|---|
| Valkey token bucket rate limit (`takeToken`, `registerRateLimit`, 5 tiers incl. `POST /auth/login` 10/min/IP, `429 RATE_LIMITED` + `Retry-After`, fast fail-open <200ms + warning throttle, `TRUST_PROXY` / Caddy `CF-Connecting-IP` resolver via `createClientIpResolver`) | ✅ | `apps/api/src/rate-limit/plugin.test.ts` (9 unit tests covering all 5 tiers, `Retry-After`, `429 RATE_LIMITED`, `user:` vs `ip:`, trusted `CF-Connecting-IP`, fail-open log, `enabled: false`); `apps/api/src/rate-limit/token-bucket.db.test.ts` (6 Valkey db 15 integration tests: 40-parallel `takeToken` & `POST /api/v1/screener/run` yielding exact 30 allowed / 10 `429 RATE_LIMITED`, injected-clock refill + `pttl`, closed-Valkey fail-open warning, production-configured Redis client fail-open <200ms with throttled warning, `user:` vs `ip:` isolation; non-atomic `GET+SET` mutation verified RED 40/40 before restoring Lua) |
| 3 API response hardening headers via `onSend` (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`) | ✅ | `apps/api/src/security-headers.test.ts`: `"API response hardening headers"` (3 tests verifying 200 `/api/v1/openapi.json`, 404, 500, and 403 `ORIGIN_MISMATCH` responses) |
| Edge/SPA hardening headers (`Content-Security-Policy`, `Strict-Transport-Security`, and headers on web SPA static responses) | 🟡 | Deferred to Caddy reverse-proxy / TLS deployment in `P8.4` (`apps/api` serves JSON API only; HSTS and CSP for web assets must be configured at the TLS edge) |
| Session cookie flags (`gt_session`: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `NODE_ENV=production`) | ✅ | `apps/api/src/security-headers.test.ts`: `"Session cookie flags"` (2 tests covering `secureCookies: true` and `secureCookies: false`) |
| CSRF / Origin guard (`registerOriginGuard` → `403 ORIGIN_MISMATCH` on missing/mismatched `Origin` for `POST/PUT/PATCH/DELETE`) | ✅ | `apps/api/src/security-headers.test.ts`: `"CSRF / Origin guard"` (`"rejects state-changing POST with mismatched or missing Origin and still includes security headers"`) |
| Log audit across `apps/` & `packages/` (0 email/password/token/secret/body leaks found) | ✅ | Task E2 grep audit across `apps/` and `packages/` (excluding `node_modules`, `dist`, `.turbo`, `*.test.*`, `*.spec.*`): `grep -rn ... -E "(\.log\.|logger\.|console\.|logging\.)"` and `grep -rn ... -iE "(email|password|token|secret|body)" \| grep -iE "(log|logger|console|warn|error|info|debug)"`. Verified: `apps/api/src/auth/routes.ts` logs `{ err: error, subject: message.subject }` on mail failure and `{ err: error }` on password reset failure (no recipient email, password, token, or `request.body`); `apps/api/src/app.ts` uses `logger: options.logger ?? false` (default Pino request/response metadata only); `apps/api/src/ws/gateway.ts` logs `{ origin, appOrigin }` on refused upgrade and `{ err, sid }` on session recheck (no cookie token); `apps/worker/src/notifier/send.ts` logs `{ channel, userId }` (no email address or content). |
| Web `/terms` BR-07 page (`TermsPage.tsx` with `TERMS_DISCLAIMER`, `RegisterPage.tsx` link, `AppFooter.tsx`) | ✅ | `apps/web/src/pages/terms/TermsPage.test.tsx` (3 tests: BR-07 disclaimer on `/terms`, link to `/terms` + preserved `accept-terms` label on `/register`, `contentinfo` footer link on `/login`) |
| Scheduled `purgeDeletedUsers` / Decree 13 automated account-deletion lifecycle (`BR-05`) | 🟡 | `apps/api/src/auth/purge.ts` (`purgeDeletedUsers`, `DELETED_ACCOUNT_RETENTION_DAYS = 7`) tested in `apps/api/src/auth/routes.db.test.ts`; automated daily schedule/Dagster job and competition-standings anonymization (`"Người dùng đã xóa"`) are pending |
| Production `TRUST_PROXY` Caddy IP config | 🟡 | `apps/api/src/client-ip.ts` (`createClientIpResolver`, `compileTrustList`) and `apps/api/src/config.ts` (`parseTrustProxy` refuses `true`); exact Caddy proxy IP/CIDR value is set at VPS deploy (`P8.4`) |
| Google OIDC & real SMTP provider | 🟡 | Dev uses Mailpit (`SMTP_URL=smtp://127.0.0.1:1025`); production SMTP relay & Google OIDC remain pending (`P8.4` / post-P8) |

## Architecture / File Map

- **Rate Limit & Contracts:**
  - `packages/contracts/src/market.ts` (`"RATE_LIMITED"` added to `problemCodeSchema`)
  - `apps/web/src/auth/error-messages.ts` (`RATE_LIMITED: "Bạn thao tác quá nhanh, vui lòng thử lại sau."` in `PROBLEM_MESSAGES`)
  - `apps/api/src/rate-limit/token-bucket.ts` (`takeToken`, inline atomic `TOKEN_BUCKET_LUA`, ready-state fast-path + 50 ms timeout + 10 s throttled fail-open logging)
  - `apps/api/src/rate-limit/plugin.ts` (`registerRateLimit`, `SCREENER_TIER` 30/min, `ORDERS_TIER` 10/s, `LOGIN_TIER` 10/min/IP, `AUTH_TIER` 5/min/IP, `DEFAULT_TIER` 300/min/IP, `Retry-After` + `429 RATE_LIMITED`)
  - `apps/api/src/server.ts` (dedicated `rateLimitRedis` client with `enableOfflineQueue: false`, `maxRetriesPerRequest: 0`)
  - `apps/api/src/rate-limit/plugin.test.ts`, `apps/api/src/rate-limit/token-bucket.db.test.ts`
- **Hardening Headers, Cookie/CSRF & Client IP:**
  - `apps/api/src/app.ts` (`registerSecurityHeaders` `onSend` hook with `SECURITY_HEADERS`, `registerOriginGuard`, `registerSessionResolver`, `registerRateLimit`, `AppOptions.rateLimit`)
  - `apps/api/src/client-ip.ts` (`createClientIpResolver`, `compileTrustList`) and `apps/api/src/config.ts` (`parseTrustProxy`)
  - `apps/api/src/auth/session.ts` (`setSessionCookie`, `clearSessionCookie`, `SESSION_COOKIE = "gt_session"`)
  - `apps/api/src/auth/origin-guard.ts` (`registerOriginGuard`, `isOriginAllowed`)
  - `apps/api/src/security-headers.test.ts`
- **Web Terms & Footer (`BR-07`):**
  - `apps/web/src/pages/terms/TermsPage.tsx` (`TERMS_DISCLAIMER`, `TermsPage`)
  - `apps/web/src/components/AppFooter.tsx` (`AppFooter`)
  - `apps/web/src/pages/auth/RegisterPage.tsx` (`<Link to="/terms">Xem điều khoản</Link>` alongside `accept-terms` checkbox)
  - `apps/web/src/router.tsx` (public `/terms` route, `<AppFooter />` in `AppLayout`)
  - `apps/web/src/pages/terms/TermsPage.test.tsx`

## Key Gotchas

- **Hook order for `user:` rate-limit keys:** `registerRateLimit` must be registered after `registerSessionResolver` in `apps/api/src/app.ts` (`buildApp`), otherwise `request.auth` is still `null` and `screener` / `orders` tiers would fall back to `ip:` keys for authenticated users.
- **`TRUST_PROXY` and Caddy `CF-Connecting-IP`:** `createClientIpResolver` (`apps/api/src/client-ip.ts`) trusts `CF-Connecting-IP` (first) and `X-Forwarded-For` only when the direct socket peer matches `TRUST_PROXY` (and `parseTrustProxy` refuses `TRUST_PROXY=true`). If Caddy in production accepts traffic bypassing Cloudflare, Caddy must strip or overwrite `CF-Connecting-IP` before forwarding to `apps/api`.
- **Fail-open resilience:** If Valkey is unavailable or returns an unexpected Lua reply, `takeToken` logs a `warn` and returns `{ allowed: true, retryAfterSeconds: 0 }` so a Valkey outage never bricks HTTP traffic.
- **Preserving `RegisterPage` checkbox semantics:** The `/terms` link in `RegisterPage.tsx` is placed as a sibling `<Link to="/terms">Xem điều khoản</Link>` next to `<Label htmlFor="accept-terms">Tôi đồng ý với điều khoản sử dụng</Label>` rather than inside the label so unit and E2E selectors (`getByLabel(/điều khoản/i)`) stay unambiguous.
