import { DEFAULT_BOARD_COLUMNS, type BoardColumns, type UserSettings } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createVerifiedTestUser, deleteTestUsers } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-settings-s14.example";
const NOW = new Date("2030-03-08T03:45:00.000Z");
const SETTINGS = "/me/settings";
const HTTP = { ok: 200, badRequest: 400 } as const;
const VOLUME_HIDDEN: BoardColumns = {
  order: ["symbol", "price", "change", "percent", "volume", "foreignNet"],
  hidden: ["volume"],
};

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

async function signedIn(name: string): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${String(Date.now())}`;
  await db
    .insertInto("sessions")
    .values({ user_id: userId, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" })
    .execute();
  return `gt_session=${token}`;
}

async function call(cookie: string, body?: object) {
  return app.inject({
    method: body === undefined ? "GET" : "PUT",
    url: `${API_PREFIX}${SETTINGS}`,
    headers: { origin: APP_ORIGIN, cookie },
    ...(body === undefined ? {} : { payload: body }),
  });
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => NOW, marketClock: () => NOW, appOrigin: APP_ORIGIN });
  await app.ready();
});

beforeEach(async () => {
  await redis.flushdb();
  await deleteTestUsers(db, DOMAIN);
});

afterAll(async () => {
  await app.close();
  await deleteTestUsers(db, DOMAIN);
  await redis.quit();
  await closeDb(db);
});

describe("user settings board columns and onboarding (F-28, BR-145)", () => {
  it("defaults to no board layout and onboarding not done", async () => {
    const cookie = await signedIn("fresh");
    expect((await call(cookie)).json<UserSettings>()).toMatchObject({ boardColumns: null, onboardingDone: false });
  });

  it("round-trips both fields and keeps them when a later PUT omits them", async () => {
    const cookie = await signedIn("roundtrip");
    const saved = await call(cookie, { publicPerformance: false, boardColumns: VOLUME_HIDDEN, onboardingDone: true });
    expect(saved.statusCode).toBe(HTTP.ok);
    expect(saved.json<UserSettings>()).toMatchObject({ boardColumns: VOLUME_HIDDEN, onboardingDone: true });

    const preS14 = await call(cookie, { publicPerformance: true });
    expect(preS14.statusCode).toBe(HTTP.ok);
    expect(preS14.json<UserSettings>()).toMatchObject({ publicPerformance: true, boardColumns: VOLUME_HIDDEN, onboardingDone: true });
    expect((await call(cookie)).json<UserSettings>()).toMatchObject({ publicPerformance: true, boardColumns: VOLUME_HIDDEN, onboardingDone: true });
  });

  it("finishing the tour alone does not touch public performance; null resets the board", async () => {
    const cookie = await signedIn("tour");
    await call(cookie, { publicPerformance: true, boardColumns: VOLUME_HIDDEN });
    const done = await call(cookie, { onboardingDone: true });
    expect(done.statusCode).toBe(HTTP.ok);
    expect(done.json<UserSettings>()).toMatchObject({ publicPerformance: true, onboardingDone: true, boardColumns: VOLUME_HIDDEN });
    const reset = await call(cookie, { boardColumns: null });
    expect(reset.json<UserSettings>().boardColumns).toBeNull();
  });

  it("treats a stored layout that no longer parses as the default instead of failing", async () => {
    const cookie = await signedIn("stale");
    await call(cookie, { boardColumns: VOLUME_HIDDEN });
    await db.updateTable("user_settings").set({ board_columns: JSON.stringify({ order: ["symbol", "removedColumn"], hidden: [] }) }).execute();
    const read = await call(cookie);
    expect(read.statusCode).toBe(HTTP.ok);
    expect(read.json<UserSettings>().boardColumns).toBeNull();
    expect((await call(cookie, { onboardingDone: true })).statusCode).toBe(HTTP.ok);
  });

  it("refuses a layout that hides or moves symbol (RF11)", async () => {
    const cookie = await signedIn("rf11");
    const hidden = await call(cookie, { boardColumns: { order: DEFAULT_BOARD_COLUMNS.order, hidden: ["symbol"] } });
    expect(hidden.statusCode).toBe(HTTP.badRequest);
    const [first, ...rest] = DEFAULT_BOARD_COLUMNS.order;
    const moved = await call(cookie, { boardColumns: { order: [...rest, first], hidden: [] } });
    expect(moved.statusCode).toBe(HTTP.badRequest);
    expect((await call(cookie)).json<UserSettings>().boardColumns).toBeNull();
  });
});
