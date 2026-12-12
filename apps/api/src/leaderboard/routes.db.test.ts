import {
  DEFAULT_DASHBOARD_LAYOUT,
  leaderboardResponseSchema,
  type DashboardLayout,
  type LeaderboardResponse,
  type UserSettings,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import { leaderboardCacheKey, writeLeaderboardCacheIfCurrent } from "./queries.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@leaderboard-test.example";
const BASE_TIME_ISO = "2030-07-15T08:00:00.000Z";
const ANCHOR_DATE = "2030-06-10";
const AS_OF_DATE = "2030-07-15";
const SETTINGS_PATH = "/me/settings";
const BOARD_DEFAULTS = { boardColumns: null, onboardingDone: false };
const LAYOUT_PATH = "/dashboard/layout";
const LEADERBOARD_PATH = "/leaderboard";
const INITIAL_CASH = 100_000_000;
const CACHE_TTL_SECONDS = 300;
const FLOAT_PRECISION = 6;

const EXPECTED = {
  optInTwr: 0.1,
  optInDrawdown: 0.25,
  medium1mTwr: 0.5,
  full1mTwr: 0.2,
  full3mTwr: 0.26,
  derivativesTwr: 0.35,
  cachedTwr: 0.15,
} as const;

const HTTP = {
  ok: 200,
  unauthorized: 401,
  forbidden: 403,
} as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

interface CallOptions {
  readonly body?: object;
  readonly cookie?: string;
}

interface SeedUserResult {
  readonly userId: string;
  readonly cookie: string;
}

interface SeedAccountInput {
  readonly userId: string;
  readonly kind: "base" | "derivatives";
  readonly purpose?: "personal" | "competition";
  readonly status?: "active" | "closed";
  readonly seasonId?: string | null;
}

interface NavSeedRow {
  readonly date: string;
  readonly twrIndex: number;
  readonly nav?: number;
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

async function seedUser(
  name: string,
  options: {
    readonly emailVerified?: boolean;
    readonly publicPerformance?: boolean;
    readonly deleted?: boolean;
  } = {},
): Promise<SeedUserResult> {
  const emailVerified = options.emailVerified ?? true;
  const created = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "unused",
      nickname: name,
      terms_accepted_at: clock.now(),
      email_verified_at: emailVerified ? clock.now() : null,
      deleted_at: options.deleted === true ? clock.now() : null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  if (options.publicPerformance !== undefined) {
    await db
      .insertInto("user_settings")
      .values({
        user_id: created.id,
        dashboard_layout: JSON.stringify(DEFAULT_DASHBOARD_LAYOUT),
        public_performance: options.publicPerformance,
        updated_at: clock.now(),
      })
      .execute();
  }

  const token = `${name}-leaderboard-session-token`;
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

  return { userId: created.id, cookie: `gt_session=${token}` };
}

async function seedAccount(input: SeedAccountInput): Promise<string> {
  const created = await db
    .insertInto("paper_accounts")
    .values({
      user_id: input.userId,
      kind: input.kind,
      purpose: input.purpose ?? "personal",
      status: input.status ?? "active",
      season_id: input.seasonId ?? null,
      initial_cash: INITIAL_CASH,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return created.id;
}

async function seedNav(accountId: string, rows: readonly NavSeedRow[]): Promise<void> {
  if (rows.length === 0) return;
  await db
    .insertInto("portfolio_nav_daily")
    .values(
      rows.map((row) => ({
        account_id: accountId,
        date: row.date,
        nav: row.nav ?? INITIAL_CASH * row.twrIndex,
        cash: row.nav ?? INITIAL_CASH * row.twrIndex,
        market_value: 0,
        net_flow: 0,
        twr_index: row.twrIndex,
      })),
    )
    .execute();
}

async function seedUserWithNav(input: {
  readonly name: string;
  readonly kind: "base" | "derivatives";
  readonly nav: readonly NavSeedRow[];
  readonly publicPerformance?: boolean;
  readonly deleted?: boolean;
  readonly purpose?: "personal" | "competition";
  readonly seasonId?: string | null;
}): Promise<SeedUserResult & { readonly accountId: string }> {
  const user = await seedUser(input.name, {
    ...(input.publicPerformance === undefined ? {} : { publicPerformance: input.publicPerformance }),
    ...(input.deleted === undefined ? {} : { deleted: input.deleted }),
  });
  const accountId = await seedAccount({
    userId: user.userId,
    kind: input.kind,
    ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
    ...(input.seasonId === undefined ? {} : { seasonId: input.seasonId }),
  });
  await seedNav(accountId, input.nav);
  return { ...user, accountId };
}

async function seedTwoPointUser(input: {
  readonly name: string;
  readonly kind: "base" | "derivatives";
  readonly endTwr: number;
  readonly publicPerformance?: boolean;
  readonly deleted?: boolean;
  readonly purpose?: "personal" | "competition";
  readonly seasonId?: string | null;
}): Promise<SeedUserResult & { readonly accountId: string }> {
  return seedUserWithNav({
    name: input.name,
    kind: input.kind,
    nav: [
      { date: ANCHOR_DATE, twrIndex: 1.0 },
      { date: AS_OF_DATE, twrIndex: input.endTwr },
    ],
    ...(input.publicPerformance === undefined ? {} : { publicPerformance: input.publicPerformance }),
    ...(input.deleted === undefined ? {} : { deleted: input.deleted }),
    ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
    ...(input.seasonId === undefined ? {} : { seasonId: input.seasonId }),
  });
}

async function cleanUp(): Promise<void> {
  await db.deleteFrom("seasons").where("name", "like", "LB Test Season%").execute();
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await redis.select(TEST_VALKEY_DB);
  await redis.del("lb:base:1m", "lb:base:3m", "lb:derivatives:1m", "lb:derivatives:3m");
}

beforeAll(async () => {
  clock = new FakeClock(new Date(BASE_TIME_ISO));
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => clock.now(),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
});

beforeEach(async () => {
  clock = new FakeClock(new Date(BASE_TIME_ISO));
  await cleanUp();
});

afterAll(async () => {
  await cleanUp();
  await app.close();
  redis.disconnect();
  await closeDb(db);
});

describe("GET/PUT /me/settings auth", () => {
  it("enforces requireAuth on GET and requireVerifiedUser on PUT /me/settings", async () => {
    const unverified = await seedUser("lb-unverified", { emailVerified: false });
    expect((await call("GET", SETTINGS_PATH)).statusCode).toBe(HTTP.unauthorized);
    expect(
      (await call("PUT", SETTINGS_PATH, { body: { publicPerformance: true } })).statusCode,
    ).toBe(HTTP.unauthorized);
    expect((await call("GET", SETTINGS_PATH, { cookie: unverified.cookie })).statusCode).toBe(
      HTTP.ok,
    );
    expect(
      (
        await call("PUT", SETTINGS_PATH, {
          cookie: unverified.cookie,
          body: { publicPerformance: true },
        })
      ).statusCode,
    ).toBe(HTTP.forbidden);
  });
});

describe("opt-in visibility and settings preservation (BR-96)", () => {
  it("excludes opt-out users, preserves dashboard_layout on PUT /me/settings, and ranks opted-in users", async () => {
    const trader = await seedUserWithNav({
      name: "lb-opt-in",
      kind: "base",
      nav: [
        { date: ANCHOR_DATE, twrIndex: 1.0 },
        { date: "2030-06-25", twrIndex: 1.2 },
        { date: "2030-07-05", twrIndex: 0.9 },
        { date: AS_OF_DATE, twrIndex: 1.1 },
      ],
    });
    const customLayout: DashboardLayout = { widgets: [{ id: "performance", x: 0, y: 0, w: 8, h: 5 }] };
    expect((await call("PUT", LAYOUT_PATH, { cookie: trader.cookie, body: customLayout })).statusCode).toBe(HTTP.ok);
    expect((await call("GET", SETTINGS_PATH, { cookie: trader.cookie })).json<UserSettings>()).toEqual({ ...BOARD_DEFAULTS, publicPerformance: false, startPage: "dashboard" });
    expect(leaderboardResponseSchema.parse((await call("GET", `${LEADERBOARD_PATH}?range=1m&kind=base`)).json()).rows).toEqual([]);

    const optInResponse = await call("PUT", SETTINGS_PATH, {
      cookie: trader.cookie,
      body: { publicPerformance: true },
    });
    expect(optInResponse.statusCode).toBe(HTTP.ok);
    expect(optInResponse.json<UserSettings>()).toEqual({ ...BOARD_DEFAULTS, publicPerformance: true, startPage: "dashboard" });
    expect((await call("GET", SETTINGS_PATH, { cookie: trader.cookie })).json<UserSettings>()).toEqual({ ...BOARD_DEFAULTS, publicPerformance: true, startPage: "dashboard" });
    expect((await call("GET", LAYOUT_PATH, { cookie: trader.cookie })).json<DashboardLayout>()).toEqual(customLayout);

    const parsed = leaderboardResponseSchema.parse(
      (await call("GET", `${LEADERBOARD_PATH}?range=1m&kind=base`)).json(),
    );
    expect(parsed.asOf).toBe(AS_OF_DATE);
    expect(parsed.rows).toHaveLength(1);
    const row = parsed.rows[0]!;
    expect(row.rank).toBe(1);
    expect(row.nickname).toBe("lb-opt-in");
    expect(row.twr).toBeCloseTo(EXPECTED.optInTwr, FLOAT_PRECISION);
    expect(row.maxDrawdown).toBeCloseTo(EXPECTED.optInDrawdown, FLOAT_PRECISION);
    expect("userId" in row).toBe(false);
    expect("email" in row).toBe(false);
  });
});

describe("start page setting (BR-118)", () => {
  it("defaults to the dashboard, stores home, and keeps it when a PUT omits startPage", async () => {
    const user = await seedUser("lb-start-page");
    expect((await call("GET", SETTINGS_PATH, { cookie: user.cookie })).json<UserSettings>().startPage).toBe("dashboard");

    const toHome = await call("PUT", SETTINGS_PATH, { cookie: user.cookie, body: { publicPerformance: false, startPage: "home" } });
    expect(toHome.json<UserSettings>()).toEqual({ ...BOARD_DEFAULTS, publicPerformance: false, startPage: "home" });

    const keep = await call("PUT", SETTINGS_PATH, { cookie: user.cookie, body: { publicPerformance: true } });
    expect(keep.json<UserSettings>()).toEqual({ ...BOARD_DEFAULTS, publicPerformance: true, startPage: "home" });
    expect((await call("GET", SETTINGS_PATH, { cookie: user.cookie })).json<UserSettings>().startPage).toBe("home");
  });
});

describe("GET /leaderboard range eligibility", () => {
  it("excludes accounts missing NAV data from the start of the 1m or 3m range", async () => {
    await seedUserWithNav({
      name: "lb-full-history",
      kind: "base",
      publicPerformance: true,
      nav: [
        { date: "2030-04-10", twrIndex: 1.0 },
        { date: "2030-06-14", twrIndex: 1.05 },
        { date: AS_OF_DATE, twrIndex: 1.26 },
      ],
    });
    await seedUserWithNav({
      name: "lb-medium-history",
      kind: "base",
      publicPerformance: true,
      nav: [
        { date: "2030-06-01", twrIndex: 1.0 },
        { date: AS_OF_DATE, twrIndex: 1.5 },
      ],
    });
    await seedUserWithNav({
      name: "lb-short-history",
      kind: "base",
      publicPerformance: true,
      nav: [
        { date: "2030-07-01", twrIndex: 1.0 },
        { date: AS_OF_DATE, twrIndex: 2.0 },
      ],
    });

    const response1m = await call("GET", `${LEADERBOARD_PATH}?range=1m&kind=base`);
    expect(response1m.statusCode).toBe(HTTP.ok);
    const body1m = leaderboardResponseSchema.parse(response1m.json());
    expect(body1m.rows.map((row) => row.nickname)).toEqual([
      "lb-medium-history",
      "lb-full-history",
    ]);
    expect(body1m.rows[0]!.twr).toBeCloseTo(EXPECTED.medium1mTwr, FLOAT_PRECISION);
    expect(body1m.rows[1]!.twr).toBeCloseTo(EXPECTED.full1mTwr, FLOAT_PRECISION);

    const response3m = await call("GET", `${LEADERBOARD_PATH}?range=3m&kind=base`);
    expect(response3m.statusCode).toBe(HTTP.ok);
    const body3m = leaderboardResponseSchema.parse(response3m.json());
    expect(body3m.rows.map((row) => row.nickname)).toEqual(["lb-full-history"]);
    expect(body3m.rows[0]!.twr).toBeCloseTo(EXPECTED.full3mTwr, FLOAT_PRECISION);
  });
});

describe("GET /leaderboard kind and account scope filtering", () => {
  it("ranks only active personal derivatives accounts when kind=derivatives", async () => {
    await seedTwoPointUser({ name: "lb-deriv-active", kind: "derivatives", endTwr: 1.35, publicPerformance: true });
    await seedTwoPointUser({ name: "lb-base-only", kind: "base", endTwr: 2.0, publicPerformance: true });
    const season = await db
      .insertInto("seasons")
      .values({
        name: "LB Test Season Derivatives",
        starts_on: "2030-06-01",
        ends_on: "2030-08-01",
        account_kind: "derivatives",
        initial_cash: INITIAL_CASH,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await seedTwoPointUser({
      name: "lb-comp-deriv",
      kind: "derivatives",
      endTwr: 3.0,
      purpose: "competition",
      seasonId: season.id,
      publicPerformance: true,
    });
    await seedTwoPointUser({
      name: "lb-deleted-deriv",
      kind: "derivatives",
      endTwr: 4.0,
      publicPerformance: true,
      deleted: true,
    });

    const response = await call("GET", `${LEADERBOARD_PATH}?range=1m&kind=derivatives`);
    expect(response.statusCode).toBe(HTTP.ok);
    const body = leaderboardResponseSchema.parse(response.json());
    expect(body.kind).toBe("derivatives");
    expect(body.rows.map((row) => row.nickname)).toEqual(["lb-deriv-active"]);
    expect(body.rows[0]!.twr).toBeCloseTo(EXPECTED.derivativesTwr, FLOAT_PRECISION);
  });
});

describe("GET /leaderboard Valkey caching", () => {
  it("caches response under lb:{kind}:{range} for 300s and serves cache hits without re-querying DB", async () => {
    const trader = await seedUser("lb-cached-trader", { publicPerformance: true });
    const accountId = await seedAccount({ userId: trader.userId, kind: "base" });
    await seedNav(accountId, [
      { date: ANCHOR_DATE, twrIndex: 1.0 },
      { date: AS_OF_DATE, twrIndex: 1.15 },
    ]);

    const firstResponse = await call("GET", `${LEADERBOARD_PATH}?range=1m&kind=base`);
    expect(firstResponse.statusCode).toBe(HTTP.ok);
    const firstBody = firstResponse.json<LeaderboardResponse>();
    expect(firstBody.rows).toHaveLength(1);
    expect(firstBody.rows[0]!.twr).toBeCloseTo(EXPECTED.cachedTwr, FLOAT_PRECISION);

    const cacheKey = "lb:base:1m";
    expect(await redis.get(cacheKey)).not.toBeNull();
    const ttl = await redis.ttl(cacheKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(CACHE_TTL_SECONDS);

    // Mutate underlying DB directly; second request must return the cached payload.
    await db
      .updateTable("portfolio_nav_daily")
      .set({ twr_index: 9.99 })
      .where("account_id", "=", accountId)
      .where("date", "=", AS_OF_DATE)
      .execute();

    const secondResponse = await call("GET", `${LEADERBOARD_PATH}?range=1m&kind=base`);
    expect(secondResponse.statusCode).toBe(HTTP.ok);
    expect(secondResponse.json<LeaderboardResponse>()).toEqual(firstBody);
  });
});

describe("GET /leaderboard opt-out race protection (C1)", () => {
  it("sends Cache-Control: no-cache and bumps lb:gen on opt-out so stale writes cannot re-poison cache", async () => {
    const trader = await seedUser("lb-optout-race", { publicPerformance: true });
    const accountId = await seedAccount({ userId: trader.userId, kind: "base" });
    await seedNav(accountId, [
      { date: ANCHOR_DATE, twrIndex: 1.0 },
      { date: AS_OF_DATE, twrIndex: 1.2 },
    ]);

    const first = await call("GET", `${LEADERBOARD_PATH}?range=1m&kind=base`);
    expect(first.statusCode).toBe(HTTP.ok);
    expect(first.headers["cache-control"]).toBe("no-cache");
    expect(first.json<LeaderboardResponse>().rows.map((r) => r.nickname)).toContain("lb-optout-race");

    const genBefore = (await redis.get("lb:gen")) ?? "0";
    const optOut = await call("PUT", SETTINGS_PATH, {
      cookie: trader.cookie,
      body: { publicPerformance: false },
    });
    expect(optOut.statusCode).toBe(HTTP.ok);
    const genAfter = await redis.get("lb:gen");
    expect(Number(genAfter)).toBeGreaterThan(Number(genBefore));
    expect(await redis.get("lb:base:1m")).toBeNull();

    // Simulate an in-flight computeLeaderboard trying to write stale data after opt-out.
    const wroteStale = await writeLeaderboardCacheIfCurrent(redis, {
      cacheKey: leaderboardCacheKey("base", "1m"),
      payload: JSON.stringify(first.json<LeaderboardResponse>()),
      expectedGeneration: genBefore,
    });
    expect(wroteStale).toBe(false);
    expect(await redis.get("lb:base:1m")).toBeNull();

    const afterOptOut = await call("GET", `${LEADERBOARD_PATH}?range=1m&kind=base`);
    expect(afterOptOut.statusCode).toBe(HTTP.ok);
    expect(afterOptOut.json<LeaderboardResponse>().rows.map((r) => r.nickname)).not.toContain("lb-optout-race");
  });
});
