import type { Season } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createVerifiedTestUser, deleteTestUsers, readWallets, reconcileAccount } from "@gemtrade/trading-store";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-market-seasons.example";
const SEASON_NAME_PREFIX = "MarketSeason-";
const START_DATE = "2030-06-10";
const END_DATE = "2030-07-10";
const REGISTRATION_MS = Date.parse("2030-06-05T03:00:00.000Z");
/** 9 June 22:00 UTC: already 10 June in Tokyo, still 9 June in New York. */
const TOKYO_STARTED_MS = Date.parse("2030-06-09T22:00:00.000Z");
const NEW_YORK_STARTED_MS = Date.parse("2030-06-10T04:30:00.000Z");
const JPY_CASH = 15_000_000;
const USD_CASH = 10_000_000;
const HTTP = { ok: 200, created: 201, badRequest: 400, conflict: 409 } as const;
const ADMIN_SEASONS_PATH = "/admin/seasons";

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let nowMs = REGISTRATION_MS;
let adminCookie = "";

async function call(
  method: InjectOptions["method"],
  path: string,
  options: { readonly body?: object; readonly cookie?: string } = {},
) {
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers: { origin: APP_ORIGIN, ...(options.cookie === undefined ? {} : { cookie: options.cookie }) },
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUserCookie(name: string): Promise<{ readonly userId: string; readonly cookie: string }> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${String(Math.random())}`;
  const now = new Date(nowMs);
  await db
    .insertInto("sessions")
    .values({ user_id: userId, token_hash: hashToken(token), last_seen_at: now, created_at: now, ip: "10.0.0.1" })
    .execute();
  return { userId, cookie: `gt_session=${token}` };
}

function payload(name: string, overrides: object = {}) {
  return {
    name: `${SEASON_NAME_PREFIX}${name}`,
    market: "tse",
    startsOn: START_DATE,
    endsOn: END_DATE,
    accountKind: "international",
    initialCash: JPY_CASH,
    ...overrides,
  };
}

async function createSeason(name: string, overrides: object = {}): Promise<Season> {
  const response = await call("POST", ADMIN_SEASONS_PATH, { cookie: adminCookie, body: payload(name, overrides) });
  expect(response.statusCode).toBe(HTTP.created);
  return response.json();
}

async function seasonStatusOf(seasonId: string): Promise<string> {
  return ((await call("GET", `/seasons/${seasonId}`)).json() as Season).status;
}

async function cleanup(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("seasons").where("name", "like", `${SEASON_NAME_PREFIX}%`).execute();
}

beforeAll(async () => {
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new Date(nowMs),
    marketClock: () => new Date(nowMs),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
  await cleanup();
  const admin = await createUserCookie("admin");
  await db.updateTable("users").set({ role: "admin" }).where("id", "=", admin.userId).execute();
  adminCookie = admin.cookie;
});

beforeEach(() => {
  nowMs = REGISTRATION_MS;
});

afterAll(async () => {
  await cleanup();
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("seasons per market (BR-199)", () => {
  it("opens one wallet in the market currency with the season capital", async () => {
    const season = await createSeason("yen");
    expect(season).toMatchObject({ market: "tse", accountKind: "international", initialCash: JPY_CASH });
    const { cookie } = await createUserCookie("yen-player");
    const entry = await call("POST", `/seasons/${season.id}/entries`, { cookie });
    expect(entry.statusCode).toBe(HTTP.created);
    const { accountId } = entry.json() as { accountId: string };
    const funded = (await readWallets(db, accountId)).filter((wallet) => wallet.available + wallet.held > 0);
    expect(funded).toEqual([{ currency: "JPY", available: JPY_CASH, held: 0 }]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
    const mine = (await call("GET", "/me/seasons", { cookie })).json() as { entries: object[] };
    expect(mine.entries).toMatchObject([{ seasonId: season.id, market: "tse", seasonStatus: "upcoming" }]);
  });

  it("starts each season on its own exchange's calendar date", async () => {
    const tokyo = await createSeason("clock-tse");
    const newYork = await createSeason("clock-us", { market: "us", initialCash: USD_CASH });
    nowMs = TOKYO_STARTED_MS;
    expect(await seasonStatusOf(tokyo.id)).toBe("running");
    expect(await seasonStatusOf(newYork.id)).toBe("upcoming");
    const late = await createUserCookie("late-player");
    const refused = await call("POST", `/seasons/${tokyo.id}/entries`, { cookie: late.cookie });
    expect(refused.json()).toMatchObject({ code: "SEASON_REGISTRATION_CLOSED" });
    expect((await call("POST", `/seasons/${newYork.id}/entries`, { cookie: late.cookie })).statusCode).toBe(HTTP.created);
    nowMs = NEW_YORK_STARTED_MS;
    expect(await seasonStatusOf(newYork.id)).toBe("running");
  });

});

describe("season administration per market (BR-199)", () => {
  it("requires a start date after today at the exchange", async () => {
    nowMs = TOKYO_STARTED_MS;
    const tokyo = await call("POST", ADMIN_SEASONS_PATH, { cookie: adminCookie, body: payload("today-tse") });
    expect(tokyo.statusCode).toBe(HTTP.badRequest);
    await createSeason("today-us", { market: "us", initialCash: USD_CASH });
  });

  it("rejects an account kind that does not belong to the market", async () => {
    const mixed = await call("POST", ADMIN_SEASONS_PATH, { cookie: adminCookie, body: payload("mixed", { accountKind: "base" }) });
    expect(mixed.statusCode).toBe(HTTP.badRequest);
  });

  it("locks the market once somebody joined, and lets an empty season change it", async () => {
    const season = await createSeason("lock");
    const path = `${ADMIN_SEASONS_PATH}/${season.id}`;
    const toXetra = await call("PUT", path, { cookie: adminCookie, body: payload("lock", { market: "xetra" }) });
    expect(toXetra.json()).toMatchObject({ market: "xetra" });
    const { cookie } = await createUserCookie("lock-player");
    await call("POST", `/seasons/${season.id}/entries`, { cookie });
    const toParis = await call("PUT", path, { cookie: adminCookie, body: payload("lock", { market: "paris" }) });
    expect(toParis.statusCode).toBe(HTTP.conflict);
    expect(toParis.json()).toMatchObject({ code: "SEASON_LOCKED" });
  });

  it("filters the public list by market", async () => {
    const tokyo = await createSeason("filter-tse");
    const london = await createSeason("filter-lse", { market: "lse" });
    const ids = async (query: string) =>
      ((await call("GET", `/seasons${query}`)).json() as { seasons: Season[] }).seasons.map((season) => season.id);
    expect(await ids("?market=lse")).toContain(london.id);
    expect(await ids("?market=lse")).not.toContain(tokyo.id);
    expect(await ids("")).toEqual(expect.arrayContaining([tokyo.id, london.id]));
    expect((await call("GET", "/seasons?market=nyse")).statusCode).toBe(HTTP.badRequest);
  });
});
