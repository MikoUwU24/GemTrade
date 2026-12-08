import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import { takeToken } from "./token-bucket.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@rate-limit-test.example";
const BASE_TIME_ISO = "2030-08-01T08:00:00.000Z";
const SCREENER_RUN_URL = `${API_PREFIX}/screener/run`;
const SCREENER_CAPACITY = 30;
const SCREENER_REFILL_PER_SECOND = 0.5;
const PARALLEL_REQUESTS = 40;
const REJECTED_REQUESTS = 10;
const AUTH_CAPACITY = 5;
const SECONDS_PER_MINUTE = 60;
const AUTH_REFILL_PER_SECOND = AUTH_CAPACITY / SECONDS_PER_MINUTE;
const REFILL_ONE_TOKEN_MS = 12_000;
const TWO_SECONDS = 2;
const TWELVE_SECONDS = 12;
const HTTP_TOO_MANY = 429;
const IP_PRIMARY = "10.10.0.1";
const IP_SECONDARY = "10.10.0.2";
const KEY_PREFIX = "rl_test:";

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

async function createVerifiedUserCookie(name: string): Promise<{ readonly userId: string; readonly cookie: string }> {
  const user = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "unused",
      nickname: name,
      terms_accepted_at: clock.now(),
      email_verified_at: clock.now(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const token = `${name}-rate-limit-token`;
  await db
    .insertInto("sessions")
    .values({
      user_id: user.id,
      token_hash: hashToken(token),
      last_seen_at: clock.now(),
      created_at: clock.now(),
      ip: IP_PRIMARY,
    })
    .execute();
  return { userId: user.id, cookie: `gt_session=${token}` };
}

function callScreenerRun(options: { readonly cookie?: string; readonly ip?: string } = {}) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({
    method: "POST",
    url: SCREENER_RUN_URL,
    headers,
    remoteAddress: options.ip ?? IP_PRIMARY,
    payload: {},
  });
}

async function deleteTestKeys(): Promise<void> {
  const keys = await redis.keys(`${KEY_PREFIX}*`);
  if (keys.length > 0) await redis.del(...keys);
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
});

beforeEach(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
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
  await deleteTestKeys();
  await app.close();
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await redis.quit();
  await closeDb(db);
});

describe("takeToken concurrency and refill on Valkey", () => {
  it("allows exactly 30 and rejects 10 out of 40 parallel takeToken calls (Review Focus 4)", async () => {
    const key = `${KEY_PREFIX}concurrent`;
    const now = clock.now().getTime();
    const calls = Array.from({ length: PARALLEL_REQUESTS }, async () =>
      takeToken(redis, { key, capacity: SCREENER_CAPACITY, refillPerSecond: SCREENER_REFILL_PER_SECOND, now }),
    );
    const results = await Promise.all(calls);
    const allowed = results.filter((entry) => entry.allowed);
    const rejected = results.filter((entry) => !entry.allowed);

    expect(allowed).toHaveLength(SCREENER_CAPACITY);
    expect(rejected).toHaveLength(REJECTED_REQUESTS);
    for (const entry of allowed) expect(entry.retryAfterSeconds).toBe(0);
    for (const entry of rejected) expect(entry.retryAfterSeconds).toBe(TWO_SECONDS);
  });

  it("refills tokens as the injected clock advances and sets key expiry", async () => {
    const key = `${KEY_PREFIX}refill`;
    const startMs = clock.now().getTime();
    for (let index = 0; index < AUTH_CAPACITY; index += 1) {
      const taken = await takeToken(redis, {
        key,
        capacity: AUTH_CAPACITY,
        refillPerSecond: AUTH_REFILL_PER_SECOND,
        now: startMs,
      });
      expect(taken).toEqual({ allowed: true, retryAfterSeconds: 0 });
    }
    const denied = await takeToken(redis, {
      key,
      capacity: AUTH_CAPACITY,
      refillPerSecond: AUTH_REFILL_PER_SECOND,
      now: startMs,
    });
    expect(denied).toEqual({ allowed: false, retryAfterSeconds: TWELVE_SECONDS });
    expect(await redis.pttl(key)).toBeGreaterThan(0);

    const refilled = await takeToken(redis, {
      key,
      capacity: AUTH_CAPACITY,
      refillPerSecond: AUTH_REFILL_PER_SECOND,
      now: startMs + REFILL_ONE_TOKEN_MS,
    });
    expect(refilled).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });
});

describe("takeToken fail-open on closed Valkey", () => {
  it("fails open and logs a warning when Valkey connection is closed", async () => {
    const closedRedis = new Redis(TEST_VALKEY_URL, { retryStrategy: () => null, maxRetriesPerRequest: 0 });
    closedRedis.on("error", () => undefined);
    await closedRedis.ping();
    await closedRedis.quit();
    const warn = vi.fn();

    const result = await takeToken(closedRedis, {
      key: `${KEY_PREFIX}closed`,
      capacity: AUTH_CAPACITY,
      refillPerSecond: AUTH_REFILL_PER_SECOND,
      now: clock.now().getTime(),
      log: { warn },
    });

    expect(result).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("fails open in <200ms with a production-configured Redis client when Valkey is down and throttles warnings (E2)", async () => {
    const productionClient = new Redis("redis://127.0.0.1:1/15");
    productionClient.on("error", () => undefined);
    const warn = vi.fn();
    const maxFailOpenMs = 200;
    try {
      const start = Date.now();
      const first = await takeToken(productionClient, {
        key: "rl:test:prod-down",
        capacity: AUTH_CAPACITY,
        refillPerSecond: AUTH_REFILL_PER_SECOND,
        now: clock.now().getTime(),
        log: { warn },
      });
      const second = await takeToken(productionClient, {
        key: "rl:test:prod-down",
        capacity: AUTH_CAPACITY,
        refillPerSecond: AUTH_REFILL_PER_SECOND,
        now: clock.now().getTime(),
        log: { warn },
      });
      const elapsedMs = Date.now() - start;

      expect(first).toEqual({ allowed: true, retryAfterSeconds: 0 });
      expect(second).toEqual({ allowed: true, retryAfterSeconds: 0 });
      expect(elapsedMs).toBeLessThan(maxFailOpenMs);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      productionClient.disconnect();
    }
  });
});

describe("HTTP rate limiting with Valkey", () => {
  it("allows 30 and rejects 10 with 429 RATE_LIMITED on 40 parallel POST /api/v1/screener/run requests (Review Focus 4)", async () => {
    const { cookie } = await createVerifiedUserCookie("alice");
    const responses = await Promise.all(
      Array.from({ length: PARALLEL_REQUESTS }, async () => callScreenerRun({ cookie })),
    );
    const passed = responses.filter((response) => response.statusCode !== HTTP_TOO_MANY);
    const limited = responses.filter((response) => response.statusCode === HTTP_TOO_MANY);

    expect(passed).toHaveLength(SCREENER_CAPACITY);
    expect(limited).toHaveLength(REJECTED_REQUESTS);
    for (const response of limited) {
      expect(response.headers["content-type"]).toContain("application/problem+json");
      expect(response.json()).toMatchObject({ status: HTTP_TOO_MANY, code: "RATE_LIMITED" });
      expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(1);
      expect(Number.isInteger(Number(response.headers["retry-after"]))).toBe(true);
    }
  });

  it("isolates authenticated user keys from IP keys and other users", async () => {
    const alice = await createVerifiedUserCookie("alice-iso");
    const bob = await createVerifiedUserCookie("bob-iso");
    for (let index = 0; index < SCREENER_CAPACITY; index += 1) {
      const response = await callScreenerRun({ cookie: alice.cookie, ip: IP_PRIMARY });
      expect(response.statusCode).not.toBe(HTTP_TOO_MANY);
    }

    const aliceLimitedSameIp = await callScreenerRun({ cookie: alice.cookie, ip: IP_PRIMARY });
    const aliceLimitedOtherIp = await callScreenerRun({ cookie: alice.cookie, ip: IP_SECONDARY });
    const bobSameIp = await callScreenerRun({ cookie: bob.cookie, ip: IP_PRIMARY });
    const guestSameIp = await callScreenerRun({ ip: IP_PRIMARY });

    expect(aliceLimitedSameIp.statusCode).toBe(HTTP_TOO_MANY);
    expect(aliceLimitedOtherIp.statusCode).toBe(HTTP_TOO_MANY);
    expect(bobSameIp.statusCode).not.toBe(HTTP_TOO_MANY);
    expect(guestSameIp.statusCode).not.toBe(HTTP_TOO_MANY);
  });
});
