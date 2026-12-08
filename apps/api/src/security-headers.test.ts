import type { OutgoingHttpHeaders } from "node:http";
import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";
import { describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "./app.js";
import { setSessionCookie } from "./auth/session.js";
import { guestOnlyAppDeps } from "./auth/test-support.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_INTERNAL_ERROR = 500;
const APP_ORIGIN = "http://localhost:5173";
const SESSION_COOKIE = "gt_session";

const EXPECTED_SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
} as const;

const unusedDatabase = {} as Kysely<DB>;

function buildTestApp(secureCookies = false) {
  return buildApp(guestOnlyAppDeps(unusedDatabase), {
    secureCookies,
    rateLimit: { enabled: false },
  });
}

function expectSecurityHeaders(headers: OutgoingHttpHeaders) {
  expect(headers["x-content-type-options"]).toBe(EXPECTED_SECURITY_HEADERS["x-content-type-options"]);
  expect(headers["referrer-policy"]).toBe(EXPECTED_SECURITY_HEADERS["referrer-policy"]);
  expect(headers["x-frame-options"]).toBe(EXPECTED_SECURITY_HEADERS["x-frame-options"]);
}

describe("API response hardening headers", () => {
  it("sets X-Content-Type-Options, Referrer-Policy, and X-Frame-Options on 200 responses", async () => {
    const app = buildTestApp();

    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/openapi.json` });

    expect(response.statusCode).toBe(HTTP_OK);
    expectSecurityHeaders(response.headers);
  });

  it("sets all three security headers on 404 responses", async () => {
    const app = buildTestApp();

    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/nonexistent-route` });

    expect(response.statusCode).toBe(HTTP_NOT_FOUND);
    expectSecurityHeaders(response.headers);
  });

  it("sets all three security headers on 500 error responses", async () => {
    const app = buildTestApp();
    app.get("/probe-error", async () => {
      throw new Error("simulated internal error");
    });

    const response = await app.inject({ method: "GET", url: "/probe-error" });

    expect(response.statusCode).toBe(HTTP_INTERNAL_ERROR);
    expectSecurityHeaders(response.headers);
  });
});

describe("Session cookie flags", () => {
  it("sets HttpOnly, SameSite=Lax, and Secure when secureCookies is true", async () => {
    const app = buildTestApp(true);
    app.post("/probe-cookie-secure", async (_request, reply) => {
      setSessionCookie(reply, "sample-session-token", { secure: true });
      return { ok: true };
    });

    const response = await app.inject({
      method: "POST",
      url: "/probe-cookie-secure",
      headers: { origin: APP_ORIGIN },
    });

    expect(response.statusCode).toBe(HTTP_OK);
    const setCookie = response.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie) ? setCookie.join("; ") : String(setCookie);
    expect(cookieHeader).toContain(`${SESSION_COOKIE}=sample-session-token`);
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Lax");
    expect(cookieHeader).toContain("Path=/");
    expect(cookieHeader).toContain("Secure");
  });

  it("sets HttpOnly and SameSite=Lax without Secure when secureCookies is false", async () => {
    const app = buildTestApp(false);
    app.post("/probe-cookie-dev", async (_request, reply) => {
      setSessionCookie(reply, "sample-session-token", { secure: false });
      return { ok: true };
    });

    const response = await app.inject({
      method: "POST",
      url: "/probe-cookie-dev",
      headers: { origin: APP_ORIGIN },
    });

    expect(response.statusCode).toBe(HTTP_OK);
    const setCookie = response.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie) ? setCookie.join("; ") : String(setCookie);
    expect(cookieHeader).toContain(`${SESSION_COOKIE}=sample-session-token`);
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Lax");
    expect(cookieHeader).not.toContain("Secure");
  });
});

describe("CSRF / Origin guard", () => {
  it("rejects state-changing POST with mismatched or missing Origin and still includes security headers", async () => {
    const app = buildTestApp();
    app.post("/probe-csrf", async () => ({ ok: true }));

    const mismatched = await app.inject({
      method: "POST",
      url: "/probe-csrf",
      headers: { origin: "https://attacker.example" },
    });
    expect(mismatched.statusCode).toBe(HTTP_FORBIDDEN);
    expect(mismatched.json()).toMatchObject({ status: HTTP_FORBIDDEN, code: "ORIGIN_MISMATCH" });
    expectSecurityHeaders(mismatched.headers);

    const missing = await app.inject({
      method: "POST",
      url: "/probe-csrf",
    });
    expect(missing.statusCode).toBe(HTTP_FORBIDDEN);
    expect(missing.json()).toMatchObject({ status: HTTP_FORBIDDEN, code: "ORIGIN_MISMATCH" });
    expectSecurityHeaders(missing.headers);

    const allowed = await app.inject({
      method: "POST",
      url: "/probe-csrf",
      headers: { origin: APP_ORIGIN },
    });
    expect(allowed.statusCode).toBe(HTTP_OK);
    expectSecurityHeaders(allowed.headers);
  });
});
