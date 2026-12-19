import { describe, expect, it } from "vitest";

import type { EodJobRegistry } from "./jobs.js";
import { buildJobsServer, JOBS_HEALTH_PATH } from "./server.js";

const TOKEN_LEN = 32;
const VALID_TOKEN = "x".repeat(TOKEN_LEN);
const SETTLE_URL = "/internal/jobs/settle-t2";
const TEST_DATE = "2026-11-24";
const CONCURRENCY_WAIT_MS = 20;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHENTICATED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

const silentLog = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

function makeRegistry(overrides: Partial<EodJobRegistry> = {}): EodJobRegistry {
  const ok = (job: keyof EodJobRegistry) =>
    async (tradingDate: string) => ({
      job,
      tradingDate,
      status: "success" as const,
      rows: 2,
      detail: { ok: true },
    });
  return {
    ["settle-t2"]: ok("settle-t2"),
    ["apply-corporate-actions"]: ok("apply-corporate-actions"),
    ["expire-instruments"]: ok("expire-instruments"),
    ["mark-to-market"]: ok("mark-to-market"),
    ["reconcile-ledger"]: ok("reconcile-ledger"),
    ["screen-diff"]: ok("screen-diff"),
    ["expire-conditional-orders"]: ok("expire-conditional-orders"),
    ["calendar-reminders"]: ok("calendar-reminders"),
    ["purge-deleted-users"]: ok("purge-deleted-users"),
    ["apply-us-corporate-actions"]: ok("apply-us-corporate-actions"),
    ["apply-eu-corporate-actions"]: ok("apply-eu-corporate-actions"),
    ["apply-tse-corporate-actions"]: ok("apply-tse-corporate-actions"),
    ...overrides,
  };
}

describe("eod jobs HTTP health and auth", () => {
  it("GET /healthz returns 200 without a token", async () => {
    const app = buildJobsServer({ jobs: makeRegistry(), token: VALID_TOKEN, log: silentLog });
    const res = await app.inject({ method: "GET", url: JOBS_HEALTH_PATH });
    expect(res.statusCode).toBe(HTTP_OK);
    expect(res.json()).toEqual({ ok: true });
    await app.close();
  });

  it("POST without or with a wrong bearer returns 401 UNAUTHENTICATED", async () => {
    const app = buildJobsServer({ jobs: makeRegistry(), token: VALID_TOKEN, log: silentLog });
    const missing = await app.inject({
      method: "POST",
      url: SETTLE_URL,
      payload: { tradingDate: TEST_DATE },
    });
    expect(missing.statusCode).toBe(HTTP_UNAUTHENTICATED);
    expect(missing.json()).toMatchObject({ code: "UNAUTHENTICATED" });

    const badBodyNoAuth = await app.inject({
      method: "POST",
      url: SETTLE_URL,
      payload: {},
    });
    expect(badBodyNoAuth.statusCode).toBe(HTTP_UNAUTHENTICATED);

    const wrong = await app.inject({
      method: "POST",
      url: SETTLE_URL,
      headers: { authorization: `Bearer ${"y".repeat(TOKEN_LEN)}` },
      payload: { tradingDate: TEST_DATE },
    });
    expect(wrong.statusCode).toBe(HTTP_UNAUTHENTICATED);
    expect(wrong.json()).toMatchObject({ code: "UNAUTHENTICATED" });
    await app.close();
  });
});

describe("eod jobs HTTP routing and locking", () => {
  it("unknown job returns 404, bad tradingDate returns 400, valid call returns job result verbatim", async () => {
    const app = buildJobsServer({ jobs: makeRegistry(), token: VALID_TOKEN, log: silentLog });
    const headers = { authorization: `Bearer ${VALID_TOKEN}` };

    const unknown = await app.inject({
      method: "POST",
      url: "/internal/jobs/nope",
      headers,
      payload: { tradingDate: TEST_DATE },
    });
    expect(unknown.statusCode).toBe(HTTP_NOT_FOUND);

    const badBody = await app.inject({
      method: "POST",
      url: SETTLE_URL,
      headers,
      payload: { tradingDate: "not-a-date" },
    });
    expect(badBody.statusCode).toBe(HTTP_BAD_REQUEST);

    const ok = await app.inject({
      method: "POST",
      url: SETTLE_URL,
      headers,
      payload: { tradingDate: TEST_DATE },
    });
    expect(ok.statusCode).toBe(HTTP_OK);
    expect(ok.json()).toEqual({
      job: "settle-t2",
      tradingDate: TEST_DATE,
      status: "success",
      rows: 2,
      detail: { ok: true },
    });
    await app.close();
  });
});

describe("eod jobs HTTP concurrency lock", () => {

  it("a second call while the same job runs returns 409 JOB_ALREADY_RUNNING; another job runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = buildJobsServer({
      jobs: makeRegistry({
        ["settle-t2"]: async (tradingDate) => {
          await gate;
          return { job: "settle-t2", tradingDate, status: "success", rows: 1, detail: {} };
        },
      }),
      token: VALID_TOKEN,
      log: silentLog,
    });
    const headers = { authorization: `Bearer ${VALID_TOKEN}` };

    const first = app.inject({
      method: "POST",
      url: SETTLE_URL,
      headers,
      payload: { tradingDate: TEST_DATE },
    });
    await new Promise((resolve) => setTimeout(resolve, CONCURRENCY_WAIT_MS));

    const conflict = await app.inject({
      method: "POST",
      url: SETTLE_URL,
      headers,
      payload: { tradingDate: TEST_DATE },
    });
    expect(conflict.statusCode).toBe(HTTP_CONFLICT);
    expect(conflict.json()).toMatchObject({ code: "JOB_ALREADY_RUNNING" });

    const other = await app.inject({
      method: "POST",
      url: "/internal/jobs/reconcile-ledger",
      headers,
      payload: { tradingDate: TEST_DATE },
    });
    expect(other.statusCode).toBe(HTTP_OK);

    release();
    expect((await first).statusCode).toBe(HTTP_OK);
    await app.close();
  });
});
