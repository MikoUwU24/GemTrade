import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestFutureContract,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  reconcileAccount,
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
const DOMAIN = "api-seasons-c2.example";
const PREFIX = "S10C2";
const STOCK_SYM = `${PREFIX}S`;
const FUT_SYM = `${PREFIX}F`;
const SEASON_NAME_PREFIX = "C2TestSeason-";
const UPCOMING_DATE = "2030-06-05";
const START_DATE = "2030-06-10";
const MID_DATE = "2030-06-12";
const END_DATE = "2030-06-15";
const FINISHED_DATE = "2030-06-18";
const UPCOMING_MS = Date.parse("2030-06-05T03:05:30.000Z"); // 10:05:30 VN
const RUNNING_MS = Date.parse("2030-06-12T03:05:30.000Z"); // 10:05:30 VN
const FINISHED_MS = Date.parse("2030-06-18T03:05:30.000Z"); // 10:05:30 VN
const BASE_SEASON_CASH = 250_000_000;
const DERIV_SEASON_CASH = 300_000_000;
const EXPECTED_JOINED_COUNT = 2;
const HTTP = {
  ok: 200,
  created: 201,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  unprocessable: 422,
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

async function createUserCookie(name: string): Promise<{ userId: string; cookie: string }> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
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
  return { userId, cookie: `gt_session=${token}` };
}

async function insertSeason(input: {
  readonly name: string;
  readonly accountKind?: "base" | "derivatives";
  readonly initialCash?: number;
  readonly cancelledAt?: Date | null;
}): Promise<string> {
  const row = await db
    .insertInto("seasons")
    .values({
      name: `${SEASON_NAME_PREFIX}${input.name}`,
      market: "vn",
      starts_on: START_DATE,
      ends_on: END_DATE,
      account_kind: input.accountKind ?? "base",
      initial_cash: input.initialCash ?? BASE_SEASON_CASH,
      rules: JSON.stringify({}),
      cancelled_at: input.cancelledAt ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function setContPhases(timestampMs: number): Promise<void> {
  await redis.hset("sys:state", "phase:HOSE", JSON.stringify({ phase: "CONT", ts: timestampMs }));
  await redis.hset("sys:state", "phase:DERIVATIVES", JSON.stringify({ phase: "CONT", ts: timestampMs }));
}

function stockOrderBody(clientOrderId: string) {
  return { clientOrderId, symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 };
}

function futuresOrderBody(clientOrderId: string) {
  return { clientOrderId, symbol: FUT_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 };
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
  await createTestFutureContract(db, {
    symbol: FUT_SYM,
    lastTradingDate: "2030-07-18",
  });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: STOCK_SYM, trading_date: UPCOMING_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "test" },
      { symbol: STOCK_SYM, trading_date: MID_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "test" },
      { symbol: STOCK_SYM, trading_date: FINISHED_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "test" },
      { symbol: FUT_SYM, trading_date: UPCOMING_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "test" },
      { symbol: FUT_SYM, trading_date: MID_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "test" },
      { symbol: FUT_SYM, trading_date: FINISHED_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "test" },
    ])
    .execute();
});

beforeEach(async () => {
  nowMs = UPCOMING_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await setContPhases(nowMs);
});

afterAll(async () => {
  await cleanupTestData();
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("Public season read routes", () => {
  it("GET /seasons and GET /seasons/:id return seasons with computed status and 404 for unknown", async () => {
    const seasonId = await insertSeason({ name: "public-list" });
    const listResponse = await call("GET", "/seasons");
    expect(listResponse.statusCode).toBe(HTTP.ok);
    const listBody = listResponse.json() as { seasons: Array<{ id: string; status: string; name: string }> };
    expect(listBody.seasons.find((season) => season.id === seasonId)).toMatchObject({
      id: seasonId,
      name: `${SEASON_NAME_PREFIX}public-list`,
      status: "upcoming",
    });

    const detailResponse = await call("GET", `/seasons/${seasonId}`);
    expect(detailResponse.statusCode).toBe(HTTP.ok);
    expect(detailResponse.json()).toMatchObject({ id: seasonId, status: "upcoming" });

    nowMs = RUNNING_MS;
    const runningResponse = await call("GET", `/seasons/${seasonId}`);
    expect(runningResponse.statusCode).toBe(HTTP.ok);
    expect(runningResponse.json()).toMatchObject({ id: seasonId, status: "running" });

    const missingResponse = await call("GET", "/seasons/00000000-0000-4000-8000-000000000000");
    expect(missingResponse.statusCode).toBe(HTTP.notFound);
    expect(missingResponse.json()).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("Season registration & competition accounts", () => {
  it("POST /seasons/:id/entries creates base & derivatives competition accounts with exact initialCash and matching ledger", async () => {
    const baseSeasonId = await insertSeason({ name: "join-base", accountKind: "base", initialCash: BASE_SEASON_CASH });
    const derivSeasonId = await insertSeason({ name: "join-deriv", accountKind: "derivatives", initialCash: DERIV_SEASON_CASH });
    const { cookie } = await createUserCookie("joiner");

    const baseJoin = await call("POST", `/seasons/${baseSeasonId}/entries`, { cookie });
    expect(baseJoin.statusCode).toBe(HTTP.created);
    const baseEntry = baseJoin.json() as { seasonId: string; accountId: string; status: string };
    expect(baseEntry).toMatchObject({ seasonId: baseSeasonId, status: "active" });

    const baseCash = await db.selectFrom("cash_balances").select(["available", "held"]).where("account_id", "=", baseEntry.accountId).executeTakeFirstOrThrow();
    expect(baseCash).toEqual({ available: BASE_SEASON_CASH, held: 0 });
    expect(await reconcileAccount(db, baseEntry.accountId)).toEqual([]);

    const derivJoin = await call("POST", `/seasons/${derivSeasonId}/entries`, { cookie });
    expect(derivJoin.statusCode).toBe(HTTP.created);
    const derivEntry = derivJoin.json() as { seasonId: string; accountId: string; status: string };
    expect(derivEntry).toMatchObject({ seasonId: derivSeasonId, status: "active" });

    const derivCash = await db.selectFrom("futures_balances").select("cash").where("account_id", "=", derivEntry.accountId).executeTakeFirstOrThrow();
    expect(derivCash).toEqual({ cash: DERIV_SEASON_CASH });
    expect(await reconcileAccount(db, derivEntry.accountId)).toEqual([]);

    const journals = await db.selectFrom("ledger_journals").select(["account_id", "kind"]).where("account_id", "in", [baseEntry.accountId, derivEntry.accountId]).execute();
    expect(journals).toHaveLength(EXPECTED_JOINED_COUNT);
    expect(journals.every((journal) => journal.kind === "account_open")).toBe(true);
  });
});

describe("User season & account listings", () => {
  it("GET /accounts and GET /me/seasons expose competition accounts with purpose, seasonId, and season summary", async () => {
    const baseSeasonId = await insertSeason({ name: "list-base", accountKind: "base", initialCash: BASE_SEASON_CASH });
    const derivSeasonId = await insertSeason({ name: "list-deriv", accountKind: "derivatives", initialCash: DERIV_SEASON_CASH });
    const { cookie } = await createUserCookie("lister");

    const baseEntry = (await call("POST", `/seasons/${baseSeasonId}/entries`, { cookie })).json() as { accountId: string };
    const derivEntry = (await call("POST", `/seasons/${derivSeasonId}/entries`, { cookie })).json() as { accountId: string };

    const accountsResponse = await call("GET", "/accounts", { cookie });
    expect(accountsResponse.statusCode).toBe(HTTP.ok);
    const { accounts } = accountsResponse.json() as {
      accounts: Array<{ id: string; purpose: string; seasonId: string | null; kind: string; initialCash: number }>;
    };
    expect(accounts.find((account) => account.id === baseEntry.accountId)).toMatchObject({
      purpose: "competition", seasonId: baseSeasonId, kind: "base", initialCash: BASE_SEASON_CASH,
    });
    expect(accounts.find((account) => account.id === derivEntry.accountId)).toMatchObject({
      purpose: "competition", seasonId: derivSeasonId, kind: "derivatives", initialCash: DERIV_SEASON_CASH,
    });
    expect(accounts.find((account) => account.purpose === "personal" && account.kind === "base")).toMatchObject({
      purpose: "personal", seasonId: null,
    });

    const meSeasonsResponse = await call("GET", "/me/seasons", { cookie });
    expect(meSeasonsResponse.statusCode).toBe(HTTP.ok);
    const meBody = meSeasonsResponse.json() as { entries: Array<Record<string, unknown>> };
    expect(meBody.entries).toHaveLength(EXPECTED_JOINED_COUNT);
    expect(meBody.entries.find((entry) => entry["seasonId"] === baseSeasonId)).toMatchObject({
      accountId: baseEntry.accountId,
      status: "active",
      name: `${SEASON_NAME_PREFIX}list-base`,
      startsOn: START_DATE,
      endsOn: END_DATE,
      accountKind: "base",
      seasonStatus: "upcoming",
    });
  });
});

describe("Season registration concurrency & window guards", () => {
  it("Review Focus 1: concurrent POST /seasons/:id/entries creates only 1 competition account and returns 201 + 409 SEASON_ALREADY_JOINED", async () => {
    const seasonId = await insertSeason({ name: "concurrent-join" });
    const { userId, cookie } = await createUserCookie("racer");

    const [responseA, responseB] = await Promise.all([
      call("POST", `/seasons/${seasonId}/entries`, { cookie }),
      call("POST", `/seasons/${seasonId}/entries`, { cookie }),
    ]);

    const statuses = [responseA.statusCode, responseB.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([HTTP.created, HTTP.conflict]);

    const loser = responseA.statusCode === HTTP.conflict ? responseA : responseB;
    expect(loser.json()).toMatchObject({ code: "SEASON_ALREADY_JOINED" });

    const compAccounts = await db
      .selectFrom("paper_accounts")
      .select("id")
      .where("user_id", "=", userId)
      .where("season_id", "=", seasonId)
      .execute();
    expect(compAccounts).toHaveLength(1);
  });

  it("POST /seasons/:id/entries rejects running, finished, and cancelled seasons with 409 SEASON_REGISTRATION_CLOSED", async () => {
    const seasonId = await insertSeason({ name: "closed-reg" });
    const cancelledId = await insertSeason({ name: "cancelled-reg", cancelledAt: new Date(UPCOMING_MS) });
    const { cookie } = await createUserCookie("latecomer");

    const cancelledResponse = await call("POST", `/seasons/${cancelledId}/entries`, { cookie });
    expect(cancelledResponse.statusCode).toBe(HTTP.conflict);
    expect(cancelledResponse.json()).toMatchObject({ code: "SEASON_REGISTRATION_CLOSED" });

    nowMs = RUNNING_MS;
    const runningResponse = await call("POST", `/seasons/${seasonId}/entries`, { cookie });
    expect(runningResponse.statusCode).toBe(HTTP.conflict);
    expect(runningResponse.json()).toMatchObject({ code: "SEASON_REGISTRATION_CLOSED" });

    nowMs = FINISHED_MS;
    const finishedResponse = await call("POST", `/seasons/${seasonId}/entries`, { cookie });
    expect(finishedResponse.statusCode).toBe(HTTP.conflict);
    expect(finishedResponse.json()).toMatchObject({ code: "SEASON_REGISTRATION_CLOSED" });
  });
});

describe("Review Focus 5: competition trading & reset guards", () => {
  it("blocks competition orders before starts_on and after ends_on (409 SEASON_NOT_RUNNING), allows during running", async () => {
    const baseSeasonId = await insertSeason({ name: "guard-base", accountKind: "base" });
    const derivSeasonId = await insertSeason({ name: "guard-deriv", accountKind: "derivatives" });
    const { cookie } = await createUserCookie("trader");

    const baseEntry = (await call("POST", `/seasons/${baseSeasonId}/entries`, { cookie })).json() as { accountId: string };
    const derivEntry = (await call("POST", `/seasons/${derivSeasonId}/entries`, { cookie })).json() as { accountId: string };

    const beforeBase = await call("POST", `/accounts/${baseEntry.accountId}/orders`, { cookie, body: stockOrderBody("c2-before-b") });
    expect(beforeBase.statusCode).toBe(HTTP.conflict);
    expect(beforeBase.json()).toMatchObject({ code: "SEASON_NOT_RUNNING" });

    const beforeDeriv = await call("POST", `/accounts/${derivEntry.accountId}/orders`, { cookie, body: futuresOrderBody("c2-before-d") });
    expect(beforeDeriv.statusCode).toBe(HTTP.conflict);
    expect(beforeDeriv.json()).toMatchObject({ code: "SEASON_NOT_RUNNING" });

    nowMs = RUNNING_MS;
    await setContPhases(nowMs);
    expect((await call("POST", `/accounts/${baseEntry.accountId}/orders`, { cookie, body: stockOrderBody("c2-run-b") })).statusCode).toBe(HTTP.created);
    expect((await call("POST", `/accounts/${derivEntry.accountId}/orders`, { cookie, body: futuresOrderBody("c2-run-d") })).statusCode).toBe(HTTP.created);

    nowMs = FINISHED_MS;
    await setContPhases(nowMs);
    const afterBase = await call("POST", `/accounts/${baseEntry.accountId}/orders`, { cookie, body: stockOrderBody("c2-after-b") });
    expect(afterBase.statusCode).toBe(HTTP.conflict);
    expect(afterBase.json()).toMatchObject({ code: "SEASON_NOT_RUNNING" });

    const afterDeriv = await call("POST", `/accounts/${derivEntry.accountId}/orders`, { cookie, body: futuresOrderBody("c2-after-d") });
    expect(afterDeriv.statusCode).toBe(HTTP.conflict);
    expect(afterDeriv.json()).toMatchObject({ code: "SEASON_NOT_RUNNING" });
  });

  it("blocks competition account reset (409 ACCOUNT_NOT_RESETTABLE) while personal accounts order and reset normally", async () => {
    const seasonId = await insertSeason({ name: "guard-reset", accountKind: "base" });
    const { cookie } = await createUserCookie("resetter");
    const entry = (await call("POST", `/seasons/${seasonId}/entries`, { cookie })).json() as { accountId: string };

    const accountsBody = (await call("GET", "/accounts", { cookie })).json() as {
      accounts: Array<{ id: string; purpose: string; kind: string }>;
    };
    const personalBaseId = accountsBody.accounts.find((account) => account.purpose === "personal" && account.kind === "base")!.id;

    const personalOrder = await call("POST", `/accounts/${personalBaseId}/orders`, { cookie, body: stockOrderBody("c2-personal-1") });
    expect(personalOrder.statusCode).toBe(HTTP.created);

    const compReset = await call("POST", `/accounts/${entry.accountId}/reset`, { cookie });
    expect(compReset.statusCode).toBe(HTTP.conflict);
    expect(compReset.json()).toMatchObject({ code: "ACCOUNT_NOT_RESETTABLE" });

    const personalReset = await call("POST", `/accounts/${personalBaseId}/reset`, { cookie });
    expect(personalReset.statusCode).toBe(HTTP.created);
  });
});

describe("Season international market guard", () => {
  it("rejects placing a season competition order on AAPL.US with 422 INSTRUMENT_MARKET_UNSUPPORTED", async () => {
    const vnSeasonId = await insertSeason({ name: "guard-us-order", accountKind: "base" });
    const { cookie } = await createUserCookie("us-season-user");

    await db
      .insertInto("instruments")
      .values({ symbol: "AAPL.US", exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
      .onConflict((oc) => oc.column("symbol").doNothing())
      .execute();
    try {
      const vnEntry = (await call("POST", `/seasons/${vnSeasonId}/entries`, { cookie })).json() as { accountId: string };
      nowMs = RUNNING_MS;
      await setContPhases(nowMs);
      const usOrder = await call("POST", `/accounts/${vnEntry.accountId}/orders`, {
        cookie,
        body: { clientOrderId: "us-season-ord", symbol: "AAPL.US", side: "buy", type: "LO", quantity: 10, limitPrice: 20_000 },
      });
      expect(usOrder.statusCode).toBe(HTTP.unprocessable);
      expect(usOrder.json()).toMatchObject({ code: "INSTRUMENT_MARKET_UNSUPPORTED" });
    } finally {
      await db.deleteFrom("instruments").where("symbol", "=", "AAPL.US").execute();
    }
  });
});
