import { DELETED_USER_NICKNAME } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
} from "@gemtrade/trading-store";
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
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-seasons-admin-c2.example";
const PREFIX = "S10A2";
const STOCK_SYM = `${PREFIX}S`;
const SEASON_NAME_PREFIX = "C2AdminSeason-";
const ADMIN_SEASONS_PATH = "/admin/seasons";
const START_DATE = "2030-08-10";
const MID_DATE = "2030-08-12";
const END_DATE = "2030-08-15";
const UPCOMING_MS = Date.parse("2030-08-05T03:05:30.000Z"); // 10:05:30 VN
const RUNNING_MS = Date.parse("2030-08-12T03:05:30.000Z"); // 10:05:30 VN
const INITIAL_CASH = 500_000_000;
const UPDATED_CASH = 750_000_000;
const HTTP = {
  ok: 200,
  created: 201,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
} as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let nowMs = UPCOMING_MS;

async function call(
  method: InjectOptions["method"],
  path: string,
  options: { readonly body?: object; readonly cookie?: string } = {},
) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers,
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUserCookie(
  name: string,
  role: "user" | "admin" = "user",
): Promise<{ userId: string; email: string; cookie: string }> {
  const email = `${name}@${DOMAIN}`;
  const userId = await createVerifiedTestUser(db, email);
  if (role === "admin") {
    await db.updateTable("users").set({ role: "admin" }).where("id", "=", userId).execute();
  }
  const token = `tok-${name}-${String(Date.now())}-${String(Math.random())}`;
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
  return { userId, email, cookie: `gt_session=${token}` };
}

function seasonPayload(nameSuffix: string, overrides: Record<string, unknown> = {}) {
  return {
    name: `${SEASON_NAME_PREFIX}${nameSuffix}`,
    startsOn: START_DATE,
    endsOn: END_DATE,
    accountKind: "base",
    initialCash: INITIAL_CASH,
    rules: {},
    ...overrides,
  };
}

async function cleanupTestData(): Promise<void> {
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
  await cleanupTestData();
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values({ symbol: STOCK_SYM, trading_date: MID_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "test" })
    .execute();
});

beforeEach(async () => {
  nowMs = UPCOMING_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await redis.hset("sys:state", "phase:HOSE", JSON.stringify({ phase: "CONT", ts: RUNNING_MS }));
});

afterAll(async () => {
  await cleanupTestData();
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("Admin season authorization", () => {
  it("enforces requireAdmin: guest gets 401 UNAUTHENTICATED, normal user gets 403 FORBIDDEN", async () => {
    const { cookie: userCookie } = await createUserCookie("normal", "user");
    const payload = seasonPayload("auth-check");

    const guestResponse = await call("POST", ADMIN_SEASONS_PATH, { body: payload });
    expect(guestResponse.statusCode).toBe(HTTP.unauthorized);
    expect(guestResponse.json()).toMatchObject({ code: "UNAUTHENTICATED" });

    const userResponse = await call("POST", ADMIN_SEASONS_PATH, { cookie: userCookie, body: payload });
    expect(userResponse.statusCode).toBe(HTTP.forbidden);
    expect(userResponse.json()).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("Admin season CRUD & lifecycle", () => {
  it("creates and updates an upcoming season, then rejects update & cancel with 409 SEASON_LOCKED when running", async () => {
    const { cookie: adminCookie } = await createUserCookie("admin1", "admin");

    const createResponse = await call("POST", ADMIN_SEASONS_PATH, {
      cookie: adminCookie,
      body: seasonPayload("crud", { rules: { minFills: 5 } }),
    });
    expect(createResponse.statusCode).toBe(HTTP.created);
    const created = createResponse.json() as { id: string; status: string; initialCash: number };
    expect(created).toMatchObject({ status: "upcoming", initialCash: INITIAL_CASH });

    const updateResponse = await call("PUT", `${ADMIN_SEASONS_PATH}/${created.id}`, {
      cookie: adminCookie,
      body: seasonPayload("crud-updated", { initialCash: UPDATED_CASH, rules: { minFills: 5 } }),
    });
    expect(updateResponse.statusCode).toBe(HTTP.ok);
    expect(updateResponse.json()).toMatchObject({
      id: created.id,
      name: `${SEASON_NAME_PREFIX}crud-updated`,
      initialCash: UPDATED_CASH,
      status: "upcoming",
    });

    nowMs = RUNNING_MS;
    const lockedUpdate = await call("PUT", `${ADMIN_SEASONS_PATH}/${created.id}`, {
      cookie: adminCookie,
      body: seasonPayload("crud-locked", { initialCash: UPDATED_CASH }),
    });
    expect(lockedUpdate.statusCode).toBe(HTTP.conflict);
    expect(lockedUpdate.json()).toMatchObject({ code: "SEASON_LOCKED" });

    const lockedCancel = await call("POST", `${ADMIN_SEASONS_PATH}/${created.id}/cancel`, { cookie: adminCookie });
    expect(lockedCancel.statusCode).toBe(HTTP.conflict);
    expect(lockedCancel.json()).toMatchObject({ code: "SEASON_LOCKED" });
  });

  it("cancels an upcoming season and sets cancelledAt", async () => {
    const { cookie: adminCookie } = await createUserCookie("admin-cancel", "admin");
    const target = (
      await call("POST", ADMIN_SEASONS_PATH, {
        cookie: adminCookie,
        body: seasonPayload("to-cancel", { accountKind: "derivatives" }),
      })
    ).json() as { id: string };

    const cancelResponse = await call("POST", `${ADMIN_SEASONS_PATH}/${target.id}/cancel`, { cookie: adminCookie });
    expect(cancelResponse.statusCode).toBe(HTTP.ok);
    expect(cancelResponse.json()).toMatchObject({ id: target.id, status: "cancelled" });
    expect((cancelResponse.json() as { cancelledAt: string | null }).cancelledAt).not.toBeNull();
  });
});

describe("Admin season start-date validation (D1, R1)", () => {
  it("rejects creating or updating an upcoming season with startsOn <= today VN with 400 VALIDATION_FAILED", async () => {
    const { cookie: adminCookie } = await createUserCookie("admin-d1", "admin");
    const todayStart = await call("POST", ADMIN_SEASONS_PATH, {
      cookie: adminCookie,
      body: seasonPayload("d1-today", { startsOn: "2030-08-05", endsOn: "2030-09-05" }),
    });
    expect(todayStart.statusCode).toBe(HTTP.badRequest);
    expect(todayStart.json()).toMatchObject({ code: "VALIDATION_FAILED" });

    const created = (
      await call("POST", ADMIN_SEASONS_PATH, {
        cookie: adminCookie,
        body: seasonPayload("r1-upcoming"),
      })
    ).json() as { id: string };

    const movedToToday = await call("PUT", `${ADMIN_SEASONS_PATH}/${created.id}`, {
      cookie: adminCookie,
      body: seasonPayload("r1-upcoming", { startsOn: "2030-08-05", endsOn: "2030-09-05" }),
    });
    expect(movedToToday.statusCode).toBe(HTTP.badRequest);
    expect(movedToToday.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });
});

describe("Admin season entries & disqualification", () => {
  it("lists entries with email and disqualifies a participant (freezes paper account and blocks new orders)", async () => {
    const { cookie: adminCookie } = await createUserCookie("admin2", "admin");
    const participant = await createUserCookie("participant", "user");

    const season = (
      await call("POST", ADMIN_SEASONS_PATH, { cookie: adminCookie, body: seasonPayload("dq") })
    ).json() as { id: string };
    const entry = (await call("POST", `/seasons/${season.id}/entries`, { cookie: participant.cookie })).json() as {
      accountId: string;
    };

    const listBefore = await call("GET", `${ADMIN_SEASONS_PATH}/${season.id}/entries`, { cookie: adminCookie });
    expect(listBefore.statusCode).toBe(HTTP.ok);
    expect((listBefore.json() as { entries: Array<Record<string, unknown>> }).entries).toMatchObject([
      { seasonId: season.id, userId: participant.userId, email: participant.email, accountId: entry.accountId, status: "active", disqualifiedReason: null },
    ]);

    const dqResponse = await call("POST", `${ADMIN_SEASONS_PATH}/${season.id}/disqualify`, {
      cookie: adminCookie,
      body: { userId: participant.userId, reason: "Vi phạm quy chế giao dịch" },
    });
    expect(dqResponse.statusCode).toBe(HTTP.ok);
    expect(dqResponse.json()).toMatchObject({
      seasonId: season.id, accountId: entry.accountId, status: "disqualified", disqualifiedReason: "Vi phạm quy chế giao dịch",
    });

    const accountRow = await db.selectFrom("paper_accounts").select("status").where("id", "=", entry.accountId).executeTakeFirstOrThrow();
    expect(accountRow.status).toBe("frozen");

    nowMs = RUNNING_MS;
    const orderResponse = await call("POST", `/accounts/${entry.accountId}/orders`, {
      cookie: participant.cookie,
      body: { clientOrderId: "dq-order-1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    expect(orderResponse.statusCode).toBe(HTTP.conflict);
    expect(orderResponse.json()).toMatchObject({ code: "ACCOUNT_STATUS_INACTIVE" });

    const listAfter = await call("GET", `${ADMIN_SEASONS_PATH}/${season.id}/entries`, { cookie: adminCookie });
    expect((listAfter.json() as { entries: Array<Record<string, unknown>> }).entries[0]).toMatchObject({
      userId: participant.userId, email: participant.email, status: "disqualified", disqualifiedReason: "Vi phạm quy chế giao dịch",
    });
  });
});

describe("Admin season update guard after entries (C2)", () => {
  it("returns 409 SEASON_LOCKED when changing accountKind or initialCash after entries exist, while allowing name updates", async () => {
    const { cookie: adminCookie } = await createUserCookie("admin-c2", "admin");
    const participant = await createUserCookie("joiner-c2", "user");

    const season = (
      await call("POST", ADMIN_SEASONS_PATH, { cookie: adminCookie, body: seasonPayload("c2-guard") })
    ).json() as { id: string };
    expect((await call("POST", `/seasons/${season.id}/entries`, { cookie: participant.cookie })).statusCode).toBe(
      HTTP.created,
    );

    const cashChange = await call("PUT", `${ADMIN_SEASONS_PATH}/${season.id}`, {
      cookie: adminCookie,
      body: seasonPayload("c2-guard", { initialCash: UPDATED_CASH }),
    });
    expect(cashChange.statusCode).toBe(HTTP.conflict);
    expect(cashChange.json()).toMatchObject({ code: "SEASON_LOCKED" });

    const kindChange = await call("PUT", `${ADMIN_SEASONS_PATH}/${season.id}`, {
      cookie: adminCookie,
      body: seasonPayload("c2-guard", { accountKind: "derivatives" }),
    });
    expect(kindChange.statusCode).toBe(HTTP.conflict);
    expect(kindChange.json()).toMatchObject({ code: "SEASON_LOCKED" });

    const nameChange = await call("PUT", `${ADMIN_SEASONS_PATH}/${season.id}`, {
      cookie: adminCookie,
      body: seasonPayload("c2-guard-renamed"),
    });
    expect(nameChange.statusCode).toBe(HTTP.ok);
  });
});

async function seedFinishedOrderAndStandings(input: {
  readonly seasonId: string;
  readonly alice: { readonly userId: string; readonly accountId: string };
  readonly bob: { readonly userId: string; readonly accountId: string };
}): Promise<void> {
  await db
    .insertInto("orders")
    .values({
      account_id: input.alice.accountId,
      client_order_id: "c3-alice-ord-1",
      request_fingerprint: "fp-c3-alice-ord-1",
      market: "HOSE",
      symbol: STOCK_SYM,
      side: "buy",
      type: "LO",
      qty: 100,
      limit_price: 45_000,
      hold_price: 45_000,
      filled_qty: 100,
      status: "filled",
      trading_date: MID_DATE,
      placed_at: new Date(RUNNING_MS),
      eligible_from: new Date(RUNNING_MS),
    })
    .execute();
  await db
    .insertInto("season_standings")
    .values([
      { season_id: input.seasonId, date: END_DATE, user_id: input.alice.userId, account_id: input.alice.accountId, rank: 1, twr: "0.25", max_drawdown: "0.02", fill_count: 5, symbol_count: 3, eligible: true },
      { season_id: input.seasonId, date: END_DATE, user_id: input.bob.userId, account_id: input.bob.accountId, rank: 2, twr: "0.10", max_drawdown: "0.01", fill_count: 5, symbol_count: 3, eligible: true },
    ])
    .execute();
}

describe("Admin disqualify recomputes latest standings snapshot (C3)", () => {
  it("drops disqualified player from finished standings, promotes rank 2 to 1, and hides disqualified orders", async () => {
    const { cookie: adminCookie } = await createUserCookie("admin-c3", "admin");
    const alice = await createUserCookie("alice-c3", "user");
    const bob = await createUserCookie("bob-c3", "user");
    const season = (await call("POST", ADMIN_SEASONS_PATH, { cookie: adminCookie, body: seasonPayload("c3-dq") })).json() as { id: string };
    const aliceEntry = (await call("POST", `/seasons/${season.id}/entries`, { cookie: alice.cookie })).json() as { accountId: string };
    const bobEntry = (await call("POST", `/seasons/${season.id}/entries`, { cookie: bob.cookie })).json() as { accountId: string };
    await seedFinishedOrderAndStandings({
      seasonId: season.id,
      alice: { userId: alice.userId, accountId: aliceEntry.accountId },
      bob: { userId: bob.userId, accountId: bobEntry.accountId },
    });

    nowMs = Date.parse("2030-08-20T03:00:00.000Z");
    const dq = await call("POST", `${ADMIN_SEASONS_PATH}/${season.id}/disqualify`, {
      cookie: adminCookie,
      body: { userId: alice.userId, reason: "Gian lận khớp lệnh" },
    });
    expect(dq.statusCode).toBe(HTTP.ok);

    const standingsResponse = await call("GET", `/seasons/${season.id}/standings`);
    expect(standingsResponse.statusCode).toBe(HTTP.ok);
    const standings = (standingsResponse.json() as { standings: Array<{ rank: number | null; eligible: boolean }> }).standings;
    expect(standings[0]).toMatchObject({ rank: 1, eligible: true });
    expect(standings[1]).toMatchObject({ rank: null, eligible: false });

    const rank1Orders = await call("GET", `/seasons/${season.id}/standings/1/orders`);
    expect(rank1Orders.statusCode).toBe(HTTP.ok);
    expect((rank1Orders.json() as { orders: unknown[] }).orders).toHaveLength(0);
    expect((await call("GET", `/seasons/${season.id}/standings/2/orders`)).statusCode).toBe(HTTP.notFound);
  });
});

describe("Admin disqualify cancels open orders and releases held cash (C6)", () => {
  it("cancels open orders, releases held cash, and removes them from listOpenOrderIds", async () => {
    const { listOpenOrderIds } = await import("@gemtrade/trading-store");
    const { cookie: adminCookie } = await createUserCookie("admin-c6", "admin");
    const participant = await createUserCookie("player-c6", "user");

    const season = (
      await call("POST", ADMIN_SEASONS_PATH, { cookie: adminCookie, body: seasonPayload("c6-cancel") })
    ).json() as { id: string };
    const entry = (await call("POST", `/seasons/${season.id}/entries`, { cookie: participant.cookie })).json() as {
      accountId: string;
    };

    nowMs = RUNNING_MS;
    const placed = await call("POST", `/accounts/${entry.accountId}/orders`, {
      cookie: participant.cookie,
      body: { clientOrderId: "c6-open-1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    expect(placed.statusCode).toBe(HTTP.created);
    const placedOrder = placed.json() as { id: string };

    const openBefore = await listOpenOrderIds(db, { symbol: STOCK_SYM, tradingDate: "2030-08-12" });
    expect(openBefore).toContain(placedOrder.id);

    const dq = await call("POST", `${ADMIN_SEASONS_PATH}/${season.id}/disqualify`, {
      cookie: adminCookie,
      body: { userId: participant.userId, reason: "Lệnh gian lận" },
    });
    expect(dq.statusCode).toBe(HTTP.ok);

    const orderAfter = await db
      .selectFrom("orders")
      .select("status")
      .where("id", "=", placedOrder.id)
      .executeTakeFirstOrThrow();
    expect(orderAfter.status).toBe("cancelled");

    const cashAfter = await db
      .selectFrom("cash_balances")
      .select("held")
      .where("account_id", "=", entry.accountId)
      .executeTakeFirstOrThrow();
    expect(cashAfter.held).toBe(0);

    const openAfter = await listOpenOrderIds(db, { symbol: STOCK_SYM, tradingDate: "2030-08-12" });
    expect(openAfter).not.toContain(placedOrder.id);
  });
});

const SECOND_RANK = 2;

describe("Admin disqualify re-ranks around anonymised standings (BR-05)", () => {
  it("re-ranks a finished season that holds a purged user's row, keeping that row ranked", async () => {
    const { cookie: adminCookie } = await createUserCookie("admin-br05", "admin");
    const alice = await createUserCookie("alice-br05", "user");
    const bob = await createUserCookie("bob-br05", "user");
    const season = (await call("POST", ADMIN_SEASONS_PATH, { cookie: adminCookie, body: seasonPayload("br05-dq") })).json() as { id: string };
    const aliceEntry = (await call("POST", `/seasons/${season.id}/entries`, { cookie: alice.cookie })).json() as { accountId: string };
    const bobEntry = (await call("POST", `/seasons/${season.id}/entries`, { cookie: bob.cookie })).json() as { accountId: string };
    await db
      .insertInto("season_standings")
      .values([
        { season_id: season.id, date: END_DATE, user_id: alice.userId, account_id: aliceEntry.accountId, rank: 1, twr: "0.25", max_drawdown: "0.02", fill_count: 5, symbol_count: 3, eligible: true },
        { season_id: season.id, date: END_DATE, user_id: null, account_id: null, rank: 2, twr: "0.20", max_drawdown: "0.02", fill_count: 5, symbol_count: 3, eligible: true },
        { season_id: season.id, date: END_DATE, user_id: bob.userId, account_id: bobEntry.accountId, rank: 3, twr: "0.10", max_drawdown: "0.01", fill_count: 5, symbol_count: 3, eligible: true },
      ])
      .execute();

    nowMs = Date.parse("2030-08-20T03:00:00.000Z");
    const dq = await call("POST", `${ADMIN_SEASONS_PATH}/${season.id}/disqualify`, {
      cookie: adminCookie,
      body: { userId: alice.userId, reason: "Gian lận khớp lệnh" },
    });
    expect(dq.statusCode).toBe(HTTP.ok);

    const standings = (await call("GET", `/seasons/${season.id}/standings`)).json() as {
      standings: Array<{ rank: number | null; nickname: string }>;
    };
    expect(standings.standings.map((row) => [row.rank, row.nickname])).toEqual([
      [1, DELETED_USER_NICKNAME],
      [SECOND_RANK, "bob-br05"],
      [null, "alice-br05"],
    ]);
  });
});
