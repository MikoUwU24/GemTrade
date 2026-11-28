import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { purgeDeletedUsers } from "./purge.js";
import { requireVerifiedUser } from "./session.js";
import { FakeClock, FakeMailer, inertSubscriber } from "./test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const AUTH = `${API_PREFIX}/auth`;
const EMAIL_DOMAIN = "@auth-test.example";
const EMAIL = `alice${EMAIL_DOMAIN}`;
const OTHER_EMAIL = `bob${EMAIL_DOMAIN}`;
const PASSWORD = "correct-horse-battery-7";
const NEW_PASSWORD = "another-horse-battery-8";
const WRONG_PASSWORD = "wrong-horse-battery-9";
const IP_A = "10.0.0.1";
const IP_B = "10.0.0.2";
const SESSION_COOKIE = "gt_session";
const PROBE_URL = "/probe-verified";

const SECOND_MS = 1000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const SESSION_IDLE_DAYS = 30;
const NICKNAME_INTERVAL_DAYS = 30;
const PURGE_AFTER_DAYS = 7;
const STILL_RETAINED_DAYS = 6;
const ALMOST_IDLE_DAYS = 29;
const SETTLE_MS = 100;
const TWO_SESSIONS = 2;
const CONCURRENT_GUESSES = 10;
const VERIFY_AND_RESET_MAILS = 2;
const VERIFY_PATH = "/verify-email";
const RESET_PATH = "/reset-password";
const LOCKOUT_SECONDS = 900;
const MAX_FAILED_LOGINS = 5;
const HTTP = {
  ok: 200,
  created: 201,
  noContent: 204,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  gone: 410,
  unprocessable: 422,
  tooMany: 429,
} as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let mailer: FakeMailer;
let clock: FakeClock;

interface CallOptions {
  readonly body?: object;
  readonly cookie?: string;
  readonly ip?: string;
  readonly origin?: string;
}

async function call(method: InjectOptions["method"], path: string, options: CallOptions = {}) {
  const headers: Record<string, string> = { origin: options.origin ?? APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({
    method,
    url: path.startsWith("/probe") ? path : `${AUTH}${path}`,
    headers,
    remoteAddress: options.ip ?? IP_A,
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

function sessionCookieOf(response: LightMyRequestResponse): string {
  const cookie = response.cookies.find((candidate) => candidate.name === SESSION_COOKIE);
  if (cookie === undefined) throw new Error(`No ${SESSION_COOKIE} cookie in ${response.statusCode} response`);
  return `${SESSION_COOKIE}=${cookie.value}`;
}

function clearsSessionCookie(response: LightMyRequestResponse): boolean {
  const cookie = response.cookies.find((candidate) => candidate.name === SESSION_COOKIE);
  return cookie !== undefined && cookie.value === "";
}

async function registerUser(email = EMAIL, password = PASSWORD) {
  return call("POST", "/register", {
    body: { email, password, nickname: "Tester", acceptTerms: true },
  });
}

async function login(email = EMAIL, options: { password?: string; ip?: string } = {}) {
  return call("POST", "/login", {
    body: { email, password: options.password ?? PASSWORD },
    ip: options.ip ?? IP_A,
  });
}

async function loginCookie(email = EMAIL, password = PASSWORD): Promise<string> {
  const response = await login(email, { password });
  expect(response.statusCode).toBe(HTTP.noContent);
  return sessionCookieOf(response);
}

async function registerVerifiedUser(email = EMAIL): Promise<string> {
  await registerUser(email);
  await call("POST", VERIFY_PATH, { body: { token: mailer.lastTokenFor(VERIFY_PATH) } });
  return loginCookie(email);
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
});

beforeEach(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await redis.flushdb();
  mailer = new FakeMailer();
  clock = new FakeClock(new Date("2026-11-24T03:00:00Z"));
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer, clock: clock.now, appOrigin: APP_ORIGIN });
  app.get(PROBE_URL, { preHandler: requireVerifiedUser }, async () => ({ ok: true }));
  await app.ready();
});

afterAll(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await redis.quit();
  await closeDb(db);
});

describe("registration and email verification", () => {
  it("sends one verification mail with an APP_ORIGIN link", async () => {
    const response = await registerUser();
    expect(response.statusCode).toBe(HTTP.created);
    expect(response.json()).toEqual({ verificationEmail: "sent" });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.to).toBe(EMAIL);
    expect(mailer.sent[0]?.text).toContain(`${APP_ORIGIN}/verify-email?token=`);
    expect(mailer.sent[0]?.html).toContain(`${APP_ORIGIN}/verify-email?token=`);
  });

  it("marks the email verified, then rejects the reused token with 410 TOKEN_USED", async () => {
    await registerUser();
    const token = mailer.lastTokenFor(VERIFY_PATH);
    const first = await call("POST", VERIFY_PATH, { body: { token } });
    const second = await call("POST", VERIFY_PATH, { body: { token } });
    expect(first.statusCode).toBe(HTTP.noContent);
    expect(second.statusCode).toBe(HTTP.gone);
    expect(second.json()).toMatchObject({ code: "TOKEN_USED" });
    const me = await call("GET", "/me", { cookie: await loginCookie() });
    expect(me.json()).toMatchObject({ email: EMAIL, emailVerified: true });
  });

  it("rejects a verification token used after 24 h + 1 s with 410 TOKEN_EXPIRED", async () => {
    await registerUser();
    clock.advance(DAY_MS + SECOND_MS);
    const response = await call("POST", VERIFY_PATH, {
      body: { token: mailer.lastTokenFor(VERIFY_PATH) },
    });
    expect(response.statusCode).toBe(HTTP.gone);
    expect(response.json()).toMatchObject({ code: "TOKEN_EXPIRED" });
  });

  it("rejects a common password with 422 PASSWORD_TOO_COMMON", async () => {
    const response = await registerUser(EMAIL, "password123");
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "PASSWORD_TOO_COMMON" });
  });

  it("treats a mixed-case, padded email as the same account (Review Focus 1)", async () => {
    expect((await registerUser(`  Foo${EMAIL_DOMAIN.toUpperCase()} `)).statusCode).toBe(HTTP.created);
    const duplicate = await registerUser(`foo${EMAIL_DOMAIN}`);
    expect(duplicate.statusCode).toBe(HTTP.conflict);
    expect(duplicate.json()).toMatchObject({ code: "EMAIL_TAKEN" });
    const response = await login(` FOO${EMAIL_DOMAIN} `);
    expect(response.statusCode).toBe(HTTP.noContent);
  });
});

describe("verification mail failure (Review Focus 5)", () => {
  it("still creates the user and reports verificationEmail: failed", async () => {
    mailer.failing = true;
    const response = await registerUser();
    expect(response.statusCode).toBe(HTTP.created);
    expect(response.json()).toEqual({ verificationEmail: "failed" });
    expect((await login()).statusCode).toBe(HTTP.noContent);
  });

  it("resends verification at most once per 60 s", async () => {
    mailer.failing = true;
    await registerUser();
    mailer.failing = false;
    const cookie = await loginCookie();
    const first = await call("POST", "/resend-verification", { cookie });
    const second = await call("POST", "/resend-verification", { cookie });
    expect(first.statusCode).toBe(HTTP.ok);
    expect(first.json()).toEqual({ verificationEmail: "sent" });
    expect(mailer.sent).toHaveLength(1);
    expect(second.statusCode).toBe(HTTP.tooMany);
    expect(second.json()).toMatchObject({ code: "RESEND_TOO_SOON" });
    const ttl = await redis.ttl(`resend_verify:${(await call("GET", "/me", { cookie })).json().id}`);
    expect(ttl).toBeGreaterThan(0);
  });

  it("keeps an unverified user a guest for verified-only routes", async () => {
    await registerUser();
    const response = await call("GET", PROBE_URL, { cookie: await loginCookie() });
    expect(response.statusCode).toBe(HTTP.forbidden);
    expect(response.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    expect((await call("GET", PROBE_URL)).statusCode).toBe(HTTP.unauthorized);
  });
});

describe("repeat login", () => {
  it("drops the previous session when logging in again with its cookie", async () => {
    await registerUser();
    await registerUser(OTHER_EMAIL);
    const aliceCookie = await loginCookie();
    const aliceUserId = (await call("GET", "/me", { cookie: aliceCookie })).json().id;
    const relogin = await call("POST", "/login", {
      body: { email: OTHER_EMAIL, password: PASSWORD },
      cookie: aliceCookie,
    });
    expect(relogin.statusCode).toBe(HTTP.noContent);
    const aliceSessions = await db.selectFrom("sessions").select("id").where("user_id", "=", aliceUserId).execute();
    expect(aliceSessions).toHaveLength(0);
  });
});

describe("session lifetime (Review Focus 3)", () => {
  it("slides the 30-day expiry and drops a session idle for 30 days + 1 s", async () => {
    await registerUser();
    const cookie = await loginCookie();
    clock.advance(DAY_MS * ALMOST_IDLE_DAYS);
    expect((await call("GET", "/me", { cookie })).statusCode).toBe(HTTP.ok);
    clock.advance(DAY_MS * ALMOST_IDLE_DAYS);
    expect((await call("GET", "/me", { cookie })).statusCode).toBe(HTTP.ok);
    clock.advance(DAY_MS * SESSION_IDLE_DAYS + SECOND_MS);
    const expired = await call("GET", "/me", { cookie });
    expect(expired.statusCode).toBe(HTTP.unauthorized);
    expect(expired.json()).toMatchObject({ code: "UNAUTHENTICATED" });
    expect(clearsSessionCookie(expired)).toBe(true);
    const rows = await db.selectFrom("sessions").innerJoin("users", "users.id", "sessions.user_id")
      .select("sessions.id").where("users.email", "=", EMAIL).execute();
    expect(rows).toHaveLength(0);
  });

  it("rejects a surviving session of a user marked deleted", async () => {
    await registerUser();
    const cookie = await loginCookie();
    await db.updateTable("users").set({ deleted_at: clock.now() }).where("email", "=", EMAIL).execute();
    const response = await call("GET", "/me", { cookie });
    expect(response.statusCode).toBe(HTTP.unauthorized);
    expect(clearsSessionCookie(response)).toBe(true);
  });

  it("logout deletes the session and clears the cookie", async () => {
    await registerUser();
    const cookie = await loginCookie();
    const response = await call("POST", "/logout", { cookie });
    expect(response.statusCode).toBe(HTTP.noContent);
    expect(clearsSessionCookie(response)).toBe(true);
    expect((await call("GET", "/me", { cookie })).statusCode).toBe(HTTP.unauthorized);
  });

  it("sets an HttpOnly, SameSite=Lax, Path=/ cookie on login", async () => {
    await registerUser();
    const header = String((await login()).headers["set-cookie"]);
    expect(header).toMatch(/^gt_session=[\w-]{43};/);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Path=/");
  });
});

describe("session management", () => {
  it("lists own sessions and deletes another of them", async () => {
    await registerUser();
    const current = await loginCookie();
    const other = await loginCookie();
    const listed = await call("GET", "/sessions", { cookie: current });
    expect(listed.json().sessions).toHaveLength(TWO_SESSIONS);
    const otherId = listed.json().sessions.find((session: { current: boolean }) => !session.current).id;
    expect((await call("DELETE", `/sessions/${otherId}`, { cookie: current })).statusCode).toBe(HTTP.noContent);
    expect((await call("GET", "/me", { cookie: other })).statusCode).toBe(HTTP.unauthorized);
    expect((await call("GET", "/me", { cookie: current })).statusCode).toBe(HTTP.ok);
  });

  it("answers 404 when deleting another user's session", async () => {
    await registerUser();
    await registerUser(OTHER_EMAIL);
    const alice = await loginCookie();
    const bob = await loginCookie(OTHER_EMAIL);
    const bobSessionId = (await call("GET", "/sessions", { cookie: bob })).json().sessions[0].id;
    const response = await call("DELETE", `/sessions/${bobSessionId}`, { cookie: alice });
    expect(response.statusCode).toBe(HTTP.notFound);
    expect(response.json()).toMatchObject({ code: "SESSION_NOT_FOUND" });
    expect((await call("GET", "/me", { cookie: bob })).statusCode).toBe(HTTP.ok);
  });

  it("limits nickname changes to one per 30 days", async () => {
    const cookie = await registerVerifiedUser();
    const first = await call("PATCH", "/me", { cookie, body: { nickname: "Nguyễn Văn A" } });
    expect(first.statusCode).toBe(HTTP.ok);
    expect(first.json()).toMatchObject({ nickname: "Nguyễn Văn A" });
    const second = await call("PATCH", "/me", { cookie, body: { nickname: "Second" } });
    expect(second.statusCode).toBe(HTTP.tooMany);
    expect(second.json()).toMatchObject({ code: "NICKNAME_CHANGE_TOO_SOON" });
    clock.advance(DAY_MS * NICKNAME_INTERVAL_DAYS);
    expect((await call("PATCH", "/me", { cookie, body: { nickname: "Third" } })).statusCode).toBe(HTTP.ok);
  });
});

describe("password reset", () => {
  it("answers 204 and sends nothing for an unknown email", async () => {
    const response = await call("POST", "/forgot-password", { body: { email: `ghost${EMAIL_DOMAIN}` } });
    expect(response.statusCode).toBe(HTTP.noContent);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    expect(mailer.sent).toHaveLength(0);
  });

  it("resets the password once and signs out every session", async () => {
    await registerUser();
    const first = await loginCookie();
    const second = await loginCookie();
    const forgot = await call("POST", "/forgot-password", { body: { email: EMAIL } });
    expect(forgot.statusCode).toBe(HTTP.noContent);
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(VERIFY_AND_RESET_MAILS));
    const token = mailer.lastTokenFor(RESET_PATH);
    expect(mailer.sent[1]?.text).toContain(`${APP_ORIGIN}/reset-password?token=`);
    const reset = await call("POST", RESET_PATH, { body: { token, password: NEW_PASSWORD } });
    expect(reset.statusCode).toBe(HTTP.noContent);
    expect((await call("GET", "/me", { cookie: first })).statusCode).toBe(HTTP.unauthorized);
    expect((await call("GET", "/me", { cookie: second })).statusCode).toBe(HTTP.unauthorized);
    expect((await login(EMAIL, { password: PASSWORD })).statusCode).toBe(HTTP.unauthorized);
    expect((await login(EMAIL, { password: NEW_PASSWORD })).statusCode).toBe(HTTP.noContent);
    const reused = await call("POST", RESET_PATH, { body: { token, password: NEW_PASSWORD } });
    expect(reused.json()).toMatchObject({ code: "TOKEN_USED" });
  });

  it("marks the email verified, since the reset link proves mailbox ownership", async () => {
    await registerUser();
    await call("POST", "/forgot-password", { body: { email: EMAIL } });
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(VERIFY_AND_RESET_MAILS));
    await call("POST", RESET_PATH, { body: { token: mailer.lastTokenFor(RESET_PATH), password: NEW_PASSWORD } });
    const cookie = await loginCookie(EMAIL, NEW_PASSWORD);
    expect((await call("GET", "/me", { cookie })).json()).toMatchObject({ emailVerified: true });
  });

  it("expires a reset link after 1 h", async () => {
    await registerUser();
    await call("POST", "/forgot-password", { body: { email: EMAIL } });
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(VERIFY_AND_RESET_MAILS));
    clock.advance(HOUR_MS + SECOND_MS);
    const response = await call("POST", RESET_PATH, {
      body: { token: mailer.lastTokenFor(RESET_PATH), password: NEW_PASSWORD },
    });
    expect(response.statusCode).toBe(HTTP.gone);
    expect(response.json()).toMatchObject({ code: "TOKEN_EXPIRED" });
  });
});

describe("account deletion", () => {
  it("locks the password check after 5 wrong attempts with 429 ACCOUNT_DELETE_LOCKED", async () => {
    await registerUser();
    const cookie = await loginCookie();
    for (let attempt = 0; attempt < MAX_FAILED_LOGINS; attempt += 1) {
      const wrong = await call("DELETE", "/account", { cookie, body: { password: WRONG_PASSWORD } });
      expect(wrong.statusCode).toBe(HTTP.forbidden);
    }
    const locked = await call("DELETE", "/account", { cookie, body: { password: PASSWORD } });
    expect(locked.statusCode).toBe(HTTP.tooMany);
    expect(locked.json()).toMatchObject({ code: "ACCOUNT_DELETE_LOCKED" });
    expect((await call("GET", "/me", { cookie })).statusCode).toBe(HTTP.ok);
  });

  it("requires the password", async () => {
    await registerUser();
    const cookie = await loginCookie();
    const response = await call("DELETE", "/account", { cookie, body: { password: WRONG_PASSWORD } });
    expect(response.statusCode).toBe(HTTP.forbidden);
    expect(response.json()).toMatchObject({ code: "INVALID_PASSWORD" });
  });

  it("signs the user out and refuses later logins", async () => {
    await registerUser();
    const cookie = await loginCookie();
    const response = await call("DELETE", "/account", { cookie, body: { password: PASSWORD } });
    expect(response.statusCode).toBe(HTTP.noContent);
    expect(clearsSessionCookie(response)).toBe(true);
    expect((await call("GET", "/me", { cookie })).statusCode).toBe(HTTP.unauthorized);
    const again = await login();
    expect(again.statusCode).toBe(HTTP.unauthorized);
    expect(again.json()).toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  it("purges users deleted 7 days + 1 s ago and keeps those deleted 6 days ago", async () => {
    await registerUser();
    await registerUser(OTHER_EMAIL);
    const now = clock.now();
    const sevenDaysAndASecondAgo = new Date(now.getTime() - DAY_MS * PURGE_AFTER_DAYS - SECOND_MS);
    await db.updateTable("users").set({ deleted_at: sevenDaysAndASecondAgo }).where("email", "=", EMAIL).execute();
    await db.updateTable("users").set({ deleted_at: new Date(now.getTime() - DAY_MS * STILL_RETAINED_DAYS) })
      .where("email", "=", OTHER_EMAIL).execute();
    expect(await purgeDeletedUsers(db, now)).toBe(1);
    const remaining = await db.selectFrom("users").select("email").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
    expect(remaining.map((user) => user.email)).toEqual([OTHER_EMAIL]);
  });
});

describe("re-registration after deletion", () => {
  it("lets the same email register again while the deleted row awaits purging", async () => {
    await registerUser();
    const cookie = await loginCookie();
    await call("DELETE", "/account", { cookie, body: { password: PASSWORD } });
    const again = await registerUser();
    expect(again.statusCode).toBe(HTTP.created);
    const rows = await db.selectFrom("users").select("deleted_at").where("email", "=", EMAIL).execute();
    expect(rows).toHaveLength(TWO_SESSIONS);
    expect(rows.filter((row) => row.deleted_at !== null)).toHaveLength(1);
    expect((await registerUser()).statusCode).toBe(HTTP.conflict);
  });
});

describe("login lockout under concurrency", () => {
  it("lets at most 5 of 10 concurrent wrong guesses reach the password check", async () => {
    await registerUser();
    const guesses = Array.from({ length: CONCURRENT_GUESSES }, () =>
      login(EMAIL, { password: WRONG_PASSWORD }),
    );
    const statuses = (await Promise.all(guesses)).map((response) => response.statusCode);
    expect(statuses.filter((status) => status === HTTP.unauthorized).length).toBeLessThanOrEqual(MAX_FAILED_LOGINS);
    expect(statuses.filter((status) => status === HTTP.tooMany)).toHaveLength(
      CONCURRENT_GUESSES - statuses.filter((status) => status === HTTP.unauthorized).length,
    );
    expect((await login()).statusCode).toBe(HTTP.tooMany);
  });
});

describe("login lockout", () => {
  it("answers an unknown email exactly like a wrong password", async () => {
    await registerUser();
    const wrongPassword = await login(EMAIL, { password: WRONG_PASSWORD });
    const unknownEmail = await login(`ghost${EMAIL_DOMAIN}`, { password: WRONG_PASSWORD });
    expect(wrongPassword.statusCode).toBe(HTTP.unauthorized);
    expect(unknownEmail.statusCode).toBe(HTTP.unauthorized);
    expect(unknownEmail.json()).toEqual(wrongPassword.json());
    expect(wrongPassword.json()).toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  it("locks after 5 failures even for the right password, and unlocks when the key lapses", async () => {
    await registerUser();
    for (let attempt = 0; attempt < MAX_FAILED_LOGINS; attempt += 1) {
      expect((await login(EMAIL, { password: WRONG_PASSWORD })).statusCode).toBe(HTTP.unauthorized);
    }
    const locked = await login();
    expect(locked.statusCode).toBe(HTTP.tooMany);
    expect(locked.json()).toMatchObject({ code: "LOGIN_LOCKED" });
    const key = `login_fail:${EMAIL}:${IP_A}`;
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(LOCKOUT_SECONDS);
    await redis.del(key);
    expect((await login()).statusCode).toBe(HTTP.noContent);
  });

  it("does not lock out another IP, and its success keeps the first IP's counter (Review Focus 4)", async () => {
    await registerUser();
    for (let attempt = 0; attempt < MAX_FAILED_LOGINS; attempt += 1) {
      await login(EMAIL, { password: WRONG_PASSWORD, ip: IP_A });
    }
    expect((await login(EMAIL, { ip: IP_B })).statusCode).toBe(HTTP.noContent);
    expect(await redis.get(`login_fail:${EMAIL}:${IP_A}`)).toBe(String(MAX_FAILED_LOGINS));
    expect((await login(EMAIL, { ip: IP_A })).statusCode).toBe(HTTP.tooMany);
  });

  it("clears only its own counter on success", async () => {
    await registerUser();
    await login(EMAIL, { password: WRONG_PASSWORD, ip: IP_A });
    await login(EMAIL, { password: WRONG_PASSWORD, ip: IP_B });
    expect((await login(EMAIL, { ip: IP_A })).statusCode).toBe(HTTP.noContent);
    expect(await redis.exists(`login_fail:${EMAIL}:${IP_A}`)).toBe(0);
    expect(await redis.get(`login_fail:${EMAIL}:${IP_B}`)).toBe("1");
  });
});

describe("CSRF origin guard", () => {
  it("rejects a POST from another origin with 403 ORIGIN_MISMATCH", async () => {
    await registerUser();
    const response = await call("POST", "/login", {
      body: { email: EMAIL, password: PASSWORD },
      origin: "http://evil.test",
    });
    expect(response.statusCode).toBe(HTTP.forbidden);
    expect(response.json()).toMatchObject({ code: "ORIGIN_MISMATCH" });
    expect(response.cookies).toHaveLength(0);
  });
});

describe("login lockout behind TRUST_PROXY (R-1)", () => {
  const PROXY_IP = "10.0.0.5";
  const REAL_CLIENT_IP = "203.0.113.50";

  async function loginWithHeaders(headers: Record<string, string>, remoteAddress: string) {
    return app.inject({
      method: "POST",
      url: `${AUTH}/login`,
      headers: { origin: APP_ORIGIN, ...headers },
      remoteAddress,
      payload: { email: EMAIL, password: WRONG_PASSWORD },
    });
  }

  beforeEach(async () => {
    await app.close();
    app = buildApp(
      { db, redis, subscriber: inertSubscriber(), mailer, clock: clock.now, appOrigin: APP_ORIGIN },
      { trustProxy: PROXY_IP },
    );
    await app.ready();
    await registerUser();
  });

  it("cannot be bypassed by rotating X-Forwarded-For or CF-Connecting-IP from an untrusted peer", async () => {
    for (let attempt = 0; attempt < MAX_FAILED_LOGINS; attempt += 1) {
      const spoofed = `192.0.2.${attempt}`;
      await loginWithHeaders({ "x-forwarded-for": spoofed, "cf-connecting-ip": spoofed }, IP_A);
    }
    const next = await loginWithHeaders({ "x-forwarded-for": "192.0.2.200", "cf-connecting-ip": "192.0.2.200" }, IP_A);
    expect(next.statusCode).toBe(HTTP.tooMany);
    expect(await redis.get(`login_fail:${EMAIL}:${IP_A}`)).toBe(String(MAX_FAILED_LOGINS + 1));
  });

  it("behind the listed proxy keys on the client the proxy appended, not a rotated leftmost X-Forwarded-For", async () => {
    for (let attempt = 0; attempt < MAX_FAILED_LOGINS; attempt += 1) {
      await loginWithHeaders({ "x-forwarded-for": `192.0.2.${attempt}, ${REAL_CLIENT_IP}` }, PROXY_IP);
    }
    const next = await loginWithHeaders({ "x-forwarded-for": `192.0.2.201, ${REAL_CLIENT_IP}` }, PROXY_IP);
    expect(next.statusCode).toBe(HTTP.tooMany);
    expect(await redis.get(`login_fail:${EMAIL}:${REAL_CLIENT_IP}`)).toBe(String(MAX_FAILED_LOGINS + 1));
  });
});

describe("purgeDeletedUsers with ledger activity", () => {
  it("purgeDeletedUsers removes a user who placed an order", async () => {
    await registerUser();
    const userRow = await db.selectFrom("users").select("id").where("email", "=", EMAIL).executeTakeFirstOrThrow();
    await db.updateTable("users").set({ email_verified_at: clock.now(), deleted_at: clock.now() }).where("id", "=", userRow.id).execute();
    const account = await db
      .insertInto("paper_accounts")
      .values({ user_id: userRow.id, kind: "base", initial_cash: 1_000_000_000 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.transaction().execute(async (trx) => {
      const journal = await trx
        .insertInto("ledger_journals")
        .values({
          account_id: account.id,
          kind: "account_open",
          ref_type: "account",
          ref_id: account.id,
          trading_date: "2026-11-23",
          occurred_at: clock.now(),
          idempotency_key: `purge-test:${account.id}`,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("ledger_postings")
        .values([
          { journal_id: journal.id, account_id: account.id, bucket: "cash.available", unit: "VND", amount: 100 },
          { journal_id: journal.id, account_id: "00000000-0000-0000-0000-000000000000", bucket: "sys.capital", unit: "VND", amount: -100 },
        ])
        .execute();
    });

    const purgeWaitDays = 8;
    const futureDate = new Date(clock.now().getTime() + purgeWaitDays * DAY_MS);
    const purged = await purgeDeletedUsers(db, futureDate);
    expect(purged).toBeGreaterThanOrEqual(1);
    const remainingUser = await db.selectFrom("users").select("id").where("id", "=", userRow.id).executeTakeFirst();
    expect(remainingUser).toBeUndefined();
    const systemAccount = await db.selectFrom("paper_accounts").select("id").where("id", "=", "00000000-0000-0000-0000-000000000000").executeTakeFirst();
    expect(systemAccount).toBeDefined();
  });
});
