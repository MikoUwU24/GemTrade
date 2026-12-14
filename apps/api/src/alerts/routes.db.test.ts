import type { Alert, AlertList, Condition } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import { ALERTS_CHANGED_CHANNEL } from "@gemtrade/contracts";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@alerts-test.example";
const SYMBOL_PREFIX = "ALT";
const SYMBOL = {
  listed: `${SYMBOL_PREFIX}FPT`,
  listedSecond: `${SYMBOL_PREFIX}VNM`,
  delisted: `${SYMBOL_PREFIX}DEL`,
  unknown: `${SYMBOL_PREFIX}NONE`,
} as const;

const BASE_TIME_ISO = "2030-04-01T03:00:00.000Z";
const EXPECTED_EXPIRES_ISO = "2030-06-30T03:00:00.000Z";
const MS_PER_DAY = 86_400_000;
const EXPIRED_ADVANCE_DAYS = 91;
const NINETY_ONE_DAYS_MS = EXPIRED_ADVANCE_DAYS * MS_PER_DAY;
const ONE_SECOND_MS = 1000;

const MAX_ACTIVE_ALERTS = 50;
const PRE_RACE_ALERTS = 45;
const CONCURRENT_CREATES = 10;
const EXPECTED_RACE_CREATED = MAX_ACTIVE_ALERTS - PRE_RACE_ALERTS;
const EXPECTED_RACE_REJECTED = CONCURRENT_CREATES - EXPECTED_RACE_CREATED;

const POLL_INTERVAL_MS = 20;
const WAIT_TIMEOUT_MS = 5000;
const MESSAGE_TIMEOUT_MS = 2000;

const HTTP = {
  ok: 200,
  created: 201,
  noContent: 204,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  unprocessable: 422,
} as const;

const RSI_CONDITION: Condition = {
  all: [
    {
      left: { kind: "indicator", params: { id: "rsi", n: 14 } },
      op: "<",
      right: { kind: "const", value: 30 },
    },
  ],
};

const TICK_PRICE_CONDITION: Condition = {
  all: [
    {
      left: { kind: "price" },
      op: ">=",
      right: { kind: "const", value: 120_000 },
    },
  ],
};

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

interface CallOptions {
  readonly body?: object;
  readonly cookie?: string;
}

async function call(method: InjectOptions["method"], path: string, options: CallOptions = {}) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers,
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUserCookie(name: string, emailVerified: boolean): Promise<string> {
  const email = `${name}${EMAIL_DOMAIN}`;
  const created = await db
    .insertInto("users")
    .values({
      email,
      password_hash: "unused",
      nickname: name,
      terms_accepted_at: clock.now(),
      email_verified_at: emailVerified ? clock.now() : null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const token = `${name}-alert-session-token`;
  await db
    .insertInto("sessions")
    .values({
      user_id: created.id,
      token_hash: hashToken(token),
      last_seen_at: clock.now(),
      created_at: clock.now(),
      ip: "10.0.0.1",
    })
    .execute();
  return `gt_session=${token}`;
}

async function userIdOf(name: string): Promise<string> {
  const row = await db
    .selectFrom("users")
    .select("id")
    .where("email", "=", `${name}${EMAIL_DOMAIN}`)
    .executeTakeFirstOrThrow();
  return row.id;
}

interface AlertOverrides {
  readonly symbol?: string;
  readonly timeframe?: "1m" | "1D";
  readonly condition?: object;
  readonly mode?: "once" | "every_bar" | "once_per_day";
  readonly cooldownSec?: number;
  readonly note?: string;
}

async function createAlert(cookie: string, overrides: AlertOverrides = {}) {
  return call("POST", "/alerts", {
    cookie,
    body: {
      symbol: overrides.symbol ?? SYMBOL.listed,
      timeframe: overrides.timeframe ?? "1D",
      condition: overrides.condition ?? RSI_CONDITION,
      mode: overrides.mode ?? "once",
      ...(overrides.cooldownSec === undefined ? {} : { cooldownSec: overrides.cooldownSec }),
      ...(overrides.note === undefined ? {} : { note: overrides.note }),
    },
  });
}

function alertOf(response: LightMyRequestResponse): Alert {
  return response.json<Alert>();
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, POLL_INTERVAL_MS);
    });
  }
  throw new Error(`Condition was not met within ${timeoutMs} ms`);
}

async function waitForSubscriber(channel: string): Promise<void> {
  await waitUntil(async () => {
    const result = (await redis.pubsub("NUMSUB", channel)) as [string, number | string];
    return Number(result[1]) > 0;
  }, WAIT_TIMEOUT_MS);
}

async function cleanUp(): Promise<void> {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await db.deleteFrom("instruments").where("symbol", "like", `${SYMBOL_PREFIX}%`).execute();
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
});

beforeEach(async () => {
  await cleanUp();
  await db
    .insertInto("instruments")
    .values([
      { symbol: SYMBOL.listed, exchange: "HOSE", kind: "stock", price_scale: 2, status: "listed" },
      { symbol: SYMBOL.listedSecond, exchange: "HOSE", kind: "stock", price_scale: 2, status: "listed" },
      { symbol: SYMBOL.delisted, exchange: "HOSE", kind: "stock", price_scale: 2, status: "delisted" },
    ])
    .execute();
  await redis.flushdb();
  clock = new FakeClock(new Date(BASE_TIME_ISO));
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: clock.now,
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

afterAll(async () => {
  await cleanUp();
  await redis.quit();
  await closeDb(db);
});

describe("access", () => {
  it("answers a guest with 401 and an unverified user with 403 EMAIL_NOT_VERIFIED", async () => {
    expect((await call("GET", "/alerts")).statusCode).toBe(HTTP.unauthorized);
    const cookie = await createUserCookie("unverified", false);
    const response = await call("GET", "/alerts", { cookie });
    expect(response.statusCode).toBe(HTTP.forbidden);
    expect(response.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    expect((await createAlert(cookie)).statusCode).toBe(HTTP.forbidden);
  });

  it("another user's alert is ALERT_NOT_FOUND for GET/PATCH/DELETE", async () => {
    const owner = await createUserCookie("owner", true);
    const intruder = await createUserCookie("intruder", true);
    const created = await createAlert(owner);
    expect(created.statusCode).toBe(HTTP.created);
    const { id } = alertOf(created);

    const getResponse = await call("GET", `/alerts/${id}`, { cookie: intruder });
    expect(getResponse.statusCode).toBe(HTTP.notFound);
    expect(getResponse.json()).toMatchObject({ code: "ALERT_NOT_FOUND" });

    const patchResponse = await call("PATCH", `/alerts/${id}`, {
      cookie: intruder,
      body: { status: "paused" },
    });
    expect(patchResponse.statusCode).toBe(HTTP.notFound);
    expect(patchResponse.json()).toMatchObject({ code: "ALERT_NOT_FOUND" });

    const deleteResponse = await call("DELETE", `/alerts/${id}`, { cookie: intruder });
    expect(deleteResponse.statusCode).toBe(HTTP.notFound);
    expect(deleteResponse.json()).toMatchObject({ code: "ALERT_NOT_FOUND" });

    const intruderList = (await call("GET", "/alerts", { cookie: intruder })).json<AlertList>();
    expect(intruderList.alerts).toHaveLength(0);

    expect((await call("GET", `/alerts/${id}`, { cookie: owner })).statusCode).toBe(HTTP.ok);
  });
});

describe("create and read", () => {
  it("creates an alert expiring in 90 days", async () => {
    const cookie = await createUserCookie("alice", true);
    const first = await createAlert(cookie, {
      symbol: SYMBOL.listed.toLowerCase(),
      timeframe: "1D",
      condition: RSI_CONDITION,
      mode: "once",
      note: "  oversold  ",
    });
    expect(first.statusCode).toBe(HTTP.created);
    const firstAlert = alertOf(first);
    expect(firstAlert).toMatchObject({
      symbol: SYMBOL.listed,
      timeframe: "1D",
      condition: RSI_CONDITION,
      mode: "once",
      cooldownSec: 300,
      tickPrice: false,
      status: "active",
      note: "oversold",
      expiresAt: EXPECTED_EXPIRES_ISO,
      lastFiredAt: null,
      createdAt: BASE_TIME_ISO,
    });

    clock.advance(ONE_SECOND_MS);
    const second = await createAlert(cookie, {
      symbol: SYMBOL.listedSecond,
      timeframe: "1m",
      condition: TICK_PRICE_CONDITION,
      mode: "every_bar",
    });
    expect(second.statusCode).toBe(HTTP.created);
    const secondAlert = alertOf(second);
    expect(secondAlert.tickPrice).toBe(true);

    const listed = (await call("GET", "/alerts", { cookie })).json<AlertList>();
    expect(listed.alerts.map((alert) => alert.id)).toEqual([secondAlert.id, firstAlert.id]);
  });
});

describe("validation", () => {
  it("refuses delisted or unknown instruments with 422 ALERT_INSTRUMENT_INACTIVE", async () => {
    const cookie = await createUserCookie("inactive", true);
    const delisted = await createAlert(cookie, { symbol: SYMBOL.delisted });
    expect(delisted.statusCode).toBe(HTTP.unprocessable);
    expect(delisted.json()).toMatchObject({ code: "ALERT_INSTRUMENT_INACTIVE" });

    const unknown = await createAlert(cookie, { symbol: SYMBOL.unknown });
    expect(unknown.statusCode).toBe(HTTP.unprocessable);
    expect(unknown.json()).toMatchObject({ code: "ALERT_INSTRUMENT_INACTIVE" });
  });

  it("invalid output returns ALERT_CONDITION_INVALID with issues, 4 clauses returns 400", async () => {
    const cookie = await createUserCookie("validation", true);
    const invalidOutput = await createAlert(cookie, {
      condition: {
        all: [
          {
            left: { kind: "indicator", params: { id: "macd", fast: 12, slow: 26, signal: 9 }, output: "bogus" },
            op: ">",
            right: { kind: "const", value: 0 },
          },
        ],
      },
    });
    expect(invalidOutput.statusCode).toBe(HTTP.badRequest);
    expect(invalidOutput.json()).toMatchObject({
      code: "ALERT_CONDITION_INVALID",
      issues: [{ path: "all.0.left.output", code: "OUTPUT_UNKNOWN" }],
    });

    const clause = TICK_PRICE_CONDITION.all[0];
    const fourClauses = await createAlert(cookie, {
      condition: { all: [clause, clause, clause, clause] },
    });
    expect(fourClauses.statusCode).toBe(HTTP.badRequest);
    expect(fourClauses.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });
});

describe("active limit", () => {
  it("51st active alert is refused with ALERT_LIMIT, also under 10 concurrent creates from 45", async () => {
    const cookie = await createUserCookie("race", true);
    for (let index = 0; index < PRE_RACE_ALERTS; index += 1) {
      const response = await createAlert(cookie, { note: `seed-${String(index)}` });
      expect(response.statusCode).toBe(HTTP.created);
    }

    const responses = await Promise.all(
      Array.from({ length: CONCURRENT_CREATES }, (_, index) =>
        createAlert(cookie, { note: `race-${String(index)}` }),
      ),
    );
    expect(responses.filter((response) => response.statusCode === HTTP.created)).toHaveLength(
      EXPECTED_RACE_CREATED,
    );
    const rejected = responses.filter((response) => response.statusCode === HTTP.unprocessable);
    expect(rejected).toHaveLength(EXPECTED_RACE_REJECTED);
    for (const response of rejected) {
      expect(response.json()).toMatchObject({ code: "ALERT_LIMIT" });
    }

    const fiftyFirst = await createAlert(cookie, { note: "fifty-first" });
    expect(fiftyFirst.statusCode).toBe(HTTP.unprocessable);
    expect(fiftyFirst.json()).toMatchObject({ code: "ALERT_LIMIT" });

    const userId = await userIdOf("race");
    const activeRows = await db
      .selectFrom("alerts")
      .select("id")
      .where("user_id", "=", userId)
      .where("status", "=", "active")
      .execute();
    expect(activeRows).toHaveLength(MAX_ACTIVE_ALERTS);
  });
});

describe("lifecycle", () => {
  it("paused alerts do not count toward the limit; reactivating past expiry returns ALERT_EXPIRED", async () => {
    const cookie = await createUserCookie("pause", true);
    const ids: string[] = [];
    for (let index = 0; index < MAX_ACTIVE_ALERTS; index += 1) {
      const created = await createAlert(cookie, { note: `a-${String(index)}` });
      expect(created.statusCode).toBe(HTTP.created);
      ids.push(alertOf(created).id);
    }

    const firstId = ids[0]!;
    const paused = await call("PATCH", `/alerts/${firstId}`, {
      cookie,
      body: { status: "paused" },
    });
    expect(paused.statusCode).toBe(HTTP.ok);
    expect(alertOf(paused).status).toBe("paused");

    const replacement = await createAlert(cookie, { note: "replacement" });
    expect(replacement.statusCode).toBe(HTTP.created);

    const reactivateAtCap = await call("PATCH", `/alerts/${firstId}`, {
      cookie,
      body: { status: "active" },
    });
    expect(reactivateAtCap.statusCode).toBe(HTTP.unprocessable);
    expect(reactivateAtCap.json()).toMatchObject({ code: "ALERT_LIMIT" });

    const replacementId = alertOf(replacement).id;
    expect((await call("DELETE", `/alerts/${replacementId}`, { cookie })).statusCode).toBe(HTTP.noContent);

    clock.advance(NINETY_ONE_DAYS_MS);
    await db
      .updateTable("sessions")
      .set({ last_seen_at: clock.now() })
      .where("user_id", "=", await userIdOf("pause"))
      .execute();
    const expiredReactivate = await call("PATCH", `/alerts/${firstId}`, {
      cookie,
      body: { status: "active" },
    });
    expect(expiredReactivate.statusCode).toBe(HTTP.conflict);
    expect(expiredReactivate.json()).toMatchObject({ code: "ALERT_EXPIRED" });
  });
});

describe("terminal statuses", () => {
  it("refuses PATCH on fired, expired, and instrument_inactive alerts with 409", async () => {
    const cookie = await createUserCookie("terminal", true);
    const created = await createAlert(cookie);
    const { id } = alertOf(created);

    await db.updateTable("alerts").set({ status: "expired" }).where("id", "=", id).execute();
    const expiredResponse = await call("PATCH", `/alerts/${id}`, { cookie, body: { status: "active" } });
    expect(expiredResponse.statusCode).toBe(HTTP.conflict);
    expect(expiredResponse.json()).toMatchObject({ code: "ALERT_EXPIRED" });

    await db.updateTable("alerts").set({ status: "instrument_inactive" }).where("id", "=", id).execute();
    const inactiveResponse = await call("PATCH", `/alerts/${id}`, { cookie, body: { status: "active" } });
    expect(inactiveResponse.statusCode).toBe(HTTP.conflict);
    expect(inactiveResponse.json()).toMatchObject({ code: "ALERT_INSTRUMENT_INACTIVE" });

    await db.updateTable("alerts").set({ status: "fired" }).where("id", "=", id).execute();
    const firedResponse = await call("PATCH", `/alerts/${id}`, { cookie, body: { status: "paused" } });
    expect(firedResponse.statusCode).toBe(HTTP.conflict);
    expect(firedResponse.json()).toMatchObject({ code: "ALERT_STATUS_CONFLICT" });
  });
});

describe("change events", () => {
  async function nextChangeEvent(
    subscriber: Redis,
    trigger: () => Promise<unknown>,
  ): Promise<unknown> {
    const received = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`No message on ${ALERTS_CHANGED_CHANNEL} within ${MESSAGE_TIMEOUT_MS} ms`)),
        MESSAGE_TIMEOUT_MS,
      );
      subscriber.once("message", (_channel, message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
    await trigger();
    return JSON.parse(await received);
  }

  it("publishes alerts:changed after create, pause and delete", async () => {
    const cookie = await createUserCookie("events", true);
    const subscriber = new Redis(TEST_VALKEY_URL);
    try {
      await subscriber.subscribe(ALERTS_CHANGED_CHANNEL);
      await waitForSubscriber(ALERTS_CHANGED_CHANNEL);

      let createdId = "";
      const createEvent = await nextChangeEvent(subscriber, async () => {
        const response = await createAlert(cookie);
        expect(response.statusCode).toBe(HTTP.created);
        createdId = alertOf(response).id;
      });
      expect(createEvent).toEqual({ id: createdId, op: "upsert" });

      const pauseEvent = await nextChangeEvent(subscriber, async () => {
        const response = await call("PATCH", `/alerts/${createdId}`, {
          cookie,
          body: { status: "paused" },
        });
        expect(response.statusCode).toBe(HTTP.ok);
      });
      expect(pauseEvent).toEqual({ id: createdId, op: "upsert" });

      const deleteEvent = await nextChangeEvent(subscriber, async () => {
        const response = await call("DELETE", `/alerts/${createdId}`, { cookie });
        expect(response.statusCode).toBe(HTTP.noContent);
      });
      expect(deleteEvent).toEqual({ id: createdId, op: "delete" });
    } finally {
      subscriber.disconnect();
    }
  });
});

describe("international market guard", () => {
  it("rejects creating an alert on a US stock with 422 INSTRUMENT_MARKET_UNSUPPORTED", async () => {
    const cookie = await createUserCookie("us-alert", true);
    await db
      .insertInto("instruments")
      .values({ symbol: "S15ALRT.US", exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
      .onConflict((oc) => oc.column("symbol").doNothing())
      .execute();
    try {
      const response = await createAlert(cookie, { symbol: "S15ALRT.US" });
      expect(response.statusCode).toBe(HTTP.unprocessable);
      expect(response.json()).toMatchObject({ code: "INSTRUMENT_MARKET_UNSUPPORTED" });
    } finally {
      await db.deleteFrom("alerts").where("symbol", "=", "S15ALRT.US").execute();
      await db.deleteFrom("instruments").where("symbol", "=", "S15ALRT.US").execute();
    }
  });
});
