import { DELETED_USER_NICKNAME } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import {
  createCompetitionAccount,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
} from "@gemtrade/trading-store";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { sql } from "kysely";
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
const DOMAIN = "api-standings-c3.example";
const PREFIX = "SEAC3";
const STOCK_A = `${PREFIX}A`;
const STOCK_B = `${PREFIX}B`;
const SEASON_NAME_PREFIX = "C3StandingsSeason-";

const START_DATE = "2030-09-02";
const SNAP_DATE_1 = "2030-09-03";
const SNAP_DATE_2 = "2030-09-05";
const END_DATE = "2030-09-06";

const UPCOMING_MS = Date.parse("2030-09-01T03:00:00.000Z"); // 10:00 VN
const RUNNING_MS = Date.parse("2030-09-05T03:00:00.000Z"); // 10:00 VN
const FINISHED_MS = Date.parse("2030-09-09T03:00:00.000Z"); // 10:00 VN
const INITIAL_CASH = 100_000_000;
const ORDER_STEP_MS = 1_000;
const EXPECTED_COUNT = 2;
const EXPECTED_STANDING_KEYS = [
  "eligible",
  "fillCount",
  "maxDrawdown",
  "nickname",
  "rank",
  "twr",
];
const EXPECTED_ORDER_KEYS = [
  "createdAt",
  "filledQuantity",
  "id",
  "limitPrice",
  "orderType",
  "priceScale",
  "quantity",
  "side",
  "status",
  "symbol",
];
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const SECOND_RANK = 2;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let nowMs = RUNNING_MS;

async function call(
  method: InjectOptions["method"],
  path: string,
  options: { readonly cookie?: string } = {},
) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({ method, url: `${API_PREFIX}${path}`, headers });
}

async function createUser(name: string): Promise<{ userId: string; cookie: string }> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-c3-${name}-${String(Date.now())}-${String(Math.random())}`;
  await db
    .insertInto("sessions")
    .values({
      user_id: userId,
      token_hash: hashToken(token),
      last_seen_at: new Date(nowMs),
      created_at: new Date(nowMs),
      ip: "10.0.0.1",
    })
    .execute();
  return { userId, cookie: `gt_session=${token}` };
}

async function insertSeason(name: string): Promise<string> {
  const row = await db
    .insertInto("seasons")
    .values({
      name: `${SEASON_NAME_PREFIX}${name}`,
      market: "vn",
      starts_on: START_DATE,
      ends_on: END_DATE,
      account_kind: "base",
      initial_cash: INITIAL_CASH,
      rules: JSON.stringify({}),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function seedEntryAndStanding(input: {
  readonly seasonId: string;
  readonly userId: string;
  readonly date: string;
  readonly rank: number | null;
  readonly twr: string;
  readonly maxDrawdown: string;
  readonly fillCount: number;
  readonly symbolCount: number;
  readonly eligible: boolean;
}): Promise<string> {
  const account = await db.transaction().execute((trx) =>
    createCompetitionAccount(trx, {
      userId: input.userId,
      seasonId: input.seasonId,
      kind: "base",
      market: "vn",
      initialCash: INITIAL_CASH,
      now: new Date(UPCOMING_MS),
    }),
  );
  await db
    .insertInto("season_entries")
    .values({
      season_id: input.seasonId,
      user_id: input.userId,
      account_id: account.id,
      status: "active",
      created_at: new Date(UPCOMING_MS),
    })
    .execute();
  await db
    .insertInto("season_standings")
    .values({
      season_id: input.seasonId,
      date: input.date,
      user_id: input.userId,
      account_id: account.id,
      rank: input.rank,
      twr: input.twr,
      max_drawdown: input.maxDrawdown,
      fill_count: input.fillCount,
      symbol_count: input.symbolCount,
      eligible: input.eligible,
    })
    .execute();
  return account.id;
}

async function seedOrder(input: {
  readonly accountId: string;
  readonly symbol: string;
  readonly clientOrderId: string;
  readonly placedAtMs?: number;
}): Promise<void> {
  const placedAt = new Date(input.placedAtMs ?? RUNNING_MS);
  await db
    .insertInto("orders")
    .values({
      account_id: input.accountId,
      client_order_id: input.clientOrderId,
      request_fingerprint: `fp-${input.clientOrderId}`,
      market: "HOSE",
      symbol: input.symbol,
      side: "buy",
      type: "LO",
      qty: 100,
      limit_price: 44_500,
      hold_price: 44_500,
      filled_qty: 100,
      status: "filled",
      trading_date: SNAP_DATE_2,
      placed_at: placedAt,
      eligible_from: placedAt,
    })
    .execute();
}

async function seedTwoSnapshotSeason(
  tag: string,
): Promise<{ seasonId: string; alphaCookie: string }> {
  const seasonId = await insertSeason(`public-standings-${tag}`);
  const u1 = await createUser(`alpha-${tag}`);
  const u2 = await createUser(`beta-${tag}`);
  const account1 = await seedEntryAndStanding({
    seasonId,
    userId: u1.userId,
    date: SNAP_DATE_2,
    rank: 1,
    twr: "0.15",
    maxDrawdown: "0.02",
    fillCount: 6,
    symbolCount: 3,
    eligible: true,
  });
  await db
    .insertInto("season_standings")
    .values({
      season_id: seasonId,
      date: SNAP_DATE_1,
      user_id: u1.userId,
      account_id: account1,
      rank: 1,
      twr: "0.05",
      max_drawdown: "0.01",
      fill_count: 5,
      symbol_count: 3,
      eligible: true,
    })
    .execute();
  await seedEntryAndStanding({
    seasonId,
    userId: u2.userId,
    date: SNAP_DATE_2,
    rank: null,
    twr: "0.25",
    maxDrawdown: "0.05",
    fillCount: 2,
    symbolCount: 1,
    eligible: false,
  });
  return { seasonId, alphaCookie: u1.cookie };
}

async function seedRankedOrdersSeason(): Promise<string> {
  const seasonId = await insertSeason("orders-visibility");
  const u1 = await createUser("rank1");
  const u11 = await createUser("rank11");
  const account1 = await seedEntryAndStanding({
    seasonId,
    userId: u1.userId,
    date: SNAP_DATE_2,
    rank: 1,
    twr: "0.20",
    maxDrawdown: "0.03",
    fillCount: 7,
    symbolCount: 3,
    eligible: true,
  });
  const account11 = await seedEntryAndStanding({
    seasonId,
    userId: u11.userId,
    date: SNAP_DATE_2,
    rank: 11,
    twr: "0.01",
    maxDrawdown: "0.08",
    fillCount: 5,
    symbolCount: 3,
    eligible: true,
  });
  const stamp = String(Date.now());
  await seedOrder({ accountId: account1, symbol: STOCK_A, clientOrderId: `ord-c3-1a-${stamp}`, placedAtMs: RUNNING_MS });
  await seedOrder({ accountId: account1, symbol: STOCK_B, clientOrderId: `ord-c3-1b-${stamp}`, placedAtMs: RUNNING_MS + ORDER_STEP_MS });
  await seedOrder({ accountId: account11, symbol: STOCK_A, clientOrderId: `ord-c3-11a-${stamp}`, placedAtMs: RUNNING_MS });
  return seasonId;
}

async function hardDeleteUser(userId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(trx);
    await trx.deleteFrom("users").where("id", "=", userId).execute();
  });
}

async function cleanup(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("seasons").where("name", "like", `${SEASON_NAME_PREFIX}%`).execute();
  await deleteTestInstruments(db, PREFIX);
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
  await createTestInstrument(db, { symbol: STOCK_A, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: STOCK_B, exchange: "HOSE", kind: "stock" });
});

beforeEach(async () => {
  nowMs = RUNNING_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
});

afterAll(async () => {
  await cleanup();
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("Public season standings API (BR-93)", () => {
  it("returns 404 for unknown season standings", async () => {
    const res = await call("GET", "/seasons/00000000-0000-4000-8000-000000000099/standings");
    expect(res.statusCode).toBe(HTTP_NOT_FOUND);
  });

  it("returns latest snapshot with Cache-Control, Vary: Cookie, and strictly standingRowSchema keys", async () => {
    const { seasonId } = await seedTwoSnapshotSeason("anon");
    const res = await call("GET", `/seasons/${seasonId}/standings`);
    expect(res.statusCode).toBe(HTTP_OK);
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
    expect(res.headers["vary"]).toBe("Cookie");

    const body = res.json<{
      seasonId: string;
      asOf: string | null;
      standings: Record<string, unknown>[];
      me: Record<string, unknown> | null;
    }>();
    expect(body.seasonId).toBe(seasonId);
    expect(body.asOf).toBe(SNAP_DATE_2);
    expect(body.me).toBeNull();
    expect(body.standings).toHaveLength(EXPECTED_COUNT);
    expect(body.standings[0]?.["rank"]).toBe(1);
    expect(body.standings[1]?.["rank"]).toBeNull();

    for (const row of body.standings) {
      expect(Object.keys(row).sort()).toEqual(EXPECTED_STANDING_KEYS);
      expect(row).not.toHaveProperty("userId");
      expect(row).not.toHaveProperty("email");
      expect(row).not.toHaveProperty("positions");
      expect(row).not.toHaveProperty("symbols");
      expect(row).not.toHaveProperty("accountId");
    }
  });

  it("returns personalized me with private, no-store and Vary: Cookie when authenticated", async () => {
    const { seasonId, alphaCookie } = await seedTwoSnapshotSeason("auth");
    const res = await call("GET", `/seasons/${seasonId}/standings`, { cookie: alphaCookie });
    expect(res.statusCode).toBe(HTTP_OK);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["vary"]).toBe("Cookie");

    const body = res.json<{ me: Record<string, unknown> | null }>();
    expect(body.me).not.toBeNull();
    expect(body.me?.["rank"]).toBe(1);
    expect(Object.keys(body.me ?? {}).sort()).toEqual(EXPECTED_STANDING_KEYS);
  });
});

describe("Public top-10 orders API (BR-94)", () => {
  it("blocks orders while season is upcoming or running, blocks rank > 10, and exposes top-10 when finished", async () => {
    const seasonId = await seedRankedOrdersSeason();

    nowMs = UPCOMING_MS;
    expect((await call("GET", `/seasons/${seasonId}/standings/1/orders`)).statusCode).toBe(HTTP_NOT_FOUND);

    nowMs = RUNNING_MS;
    expect((await call("GET", `/seasons/${seasonId}/standings/1/orders`)).statusCode).toBe(HTTP_NOT_FOUND);

    nowMs = FINISHED_MS;
    expect((await call("GET", `/seasons/${seasonId}/standings/11/orders`)).statusCode).toBe(HTTP_NOT_FOUND);
    expect((await call("GET", `/seasons/${seasonId}/standings/0/orders`)).statusCode).toBe(HTTP_NOT_FOUND);

    const resRank1 = await call("GET", `/seasons/${seasonId}/standings/1/orders`);
    expect(resRank1.statusCode).toBe(HTTP_OK);
    const body = resRank1.json<{
      seasonId: string;
      rank: number;
      orders: Record<string, unknown>[];
    }>();
    expect(body.seasonId).toBe(seasonId);
    expect(body.rank).toBe(1);
    expect(body.orders).toHaveLength(EXPECTED_COUNT);
    expect(body.orders.map((o) => o["symbol"])).toEqual([STOCK_A, STOCK_B]);
    for (const order of body.orders) {
      expect(Object.keys(order).sort()).toEqual(EXPECTED_ORDER_KEYS);
      expect(order).not.toHaveProperty("userId");
      expect(order).not.toHaveProperty("email");
      expect(order).not.toHaveProperty("accountId");
    }
  });
});

describe("Purged users in finished seasons (BR-05)", () => {
  it("shows a hard-deleted user's standing as the deleted-user nickname with no public orders", async () => {
    const seasonId = await insertSeason("purged-user");
    const gone = await createUser("gone");
    const kept = await createUser("kept");
    const goneAccount = await seedEntryAndStanding({
      seasonId,
      userId: gone.userId,
      date: END_DATE,
      rank: 1,
      twr: "0.30",
      maxDrawdown: "0.02",
      fillCount: 6,
      symbolCount: 3,
      eligible: true,
    });
    await seedEntryAndStanding({
      seasonId,
      userId: kept.userId,
      date: END_DATE,
      rank: 2,
      twr: "0.10",
      maxDrawdown: "0.04",
      fillCount: 6,
      symbolCount: 3,
      eligible: true,
    });
    await seedOrder({ accountId: goneAccount, symbol: STOCK_A, clientOrderId: `ord-c3-gone-${String(Date.now())}` });

    await hardDeleteUser(gone.userId);
    nowMs = FINISHED_MS;

    const standings = await call("GET", `/seasons/${seasonId}/standings`);
    expect(standings.statusCode).toBe(HTTP_OK);
    const body = standings.json<{ standings: { rank: number | null; nickname: string }[] }>();
    expect(body.standings.map((row) => [row.rank, row.nickname])).toEqual([
      [1, DELETED_USER_NICKNAME],
      [SECOND_RANK, expect.not.stringMatching(DELETED_USER_NICKNAME)],
    ]);

    const orders = await call("GET", `/seasons/${seasonId}/standings/1/orders`);
    expect(orders.statusCode).toBe(HTTP_OK);
    expect(orders.json<{ orders: unknown[] }>().orders).toEqual([]);
  });
});
