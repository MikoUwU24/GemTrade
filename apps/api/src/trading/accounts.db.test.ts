import { BASE_INITIAL_CASH, DERIVATIVES_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createTestWarrant,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  postJournal,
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
const DOMAIN = "api-accounts-s6.example";
const PREFIX = "S6A";
const STOCK_SYM = `${PREFIX}S`;
const DELISTED_SYM = `${PREFIX}DEL`;
const CW_SYM = `${PREFIX}CW`;
const TRADE_DATE = "2026-11-23";
const T2_DATE = "2026-11-25";
const PLACED_MS = Date.parse("2026-11-23T03:05:30.000Z");
const DAYS_PER_WEEK = 7;
const MS_PER_DAY = 86_400_000;
const SEVEN_DAYS_MS = DAYS_PER_WEEK * MS_PER_DAY;
const CLOCK_SKEW_MS = 10_000;
const SUB_WAIT_RETRIES = 50;
const SUB_WAIT_POLL_MS = 20;
const EXPECTED_ACCOUNTS_COUNT = 2;
const HTTP = { ok: 200, created: 201, conflict: 409, unprocessable: 422, tooMany: 429 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let wallNowMs = Date.now() + CLOCK_SKEW_MS;
let marketNowMs = PLACED_MS;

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
  const token = `tok-${name}-${String(Date.now())}`;
  await db
    .insertInto("sessions")
    .values({
      user_id: userId,
      token_hash: hashToken(token),
      last_seen_at: new Date(wallNowMs),
      created_at: new Date(wallNowMs),
      ip: "10.0.0.1",
    })
    .execute();
  return { userId, cookie: `gt_session=${token}` };
}

async function waitForSubscriber(sub: Redis, channel: string): Promise<void> {
  for (let attempt = 0; attempt < SUB_WAIT_RETRIES; attempt += 1) {
    const [, count] = (await sub.pubsub("NUMSUB", channel)) as [string, number];
    if (count > 0) return;
    await new Promise((resolve) => setTimeout(resolve, SUB_WAIT_POLL_MS));
  }
  throw new Error(`Timed out waiting for subscriber on ${channel}`);
}

beforeAll(async () => {
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new Date(wallNowMs),
    marketClock: () => new Date(marketNowMs),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: DELISTED_SYM, exchange: "HOSE", kind: "stock" });
  await db.updateTable("instruments").set({ status: "delisted" }).where("symbol", "=", DELISTED_SYM).execute();
  await db.insertInto("ohlcv_1d").values({ symbol: DELISTED_SYM, date: "2026-11-20", open: 12000, high: 12000, low: 12000, close: 12300, volume: 100, source: "dnse" }).execute();
  await createTestWarrant(db, { symbol: CW_SYM, underlying: STOCK_SYM, exercisePrice: 40000, conversionRatio: "4.0000", maturityDate: "2026-11-27", lastTradingDate: "2026-11-20" });
  await db.insertInto("reference_prices").values([
    { symbol: STOCK_SYM, trading_date: TRADE_DATE, ref: 45000, ceil: 48150, floor: 41850, source: "dnse" },
    { symbol: CW_SYM, trading_date: TRADE_DATE, ref: 2000, ceil: 2500, floor: 1500, source: "dnse" },
  ]).execute();
});

beforeEach(async () => {
  wallNowMs = Date.now() + CLOCK_SKEW_MS;
  marketNowMs = PLACED_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await redis.hset("sys:state", "phase:HOSE", JSON.stringify({ phase: "CONT", ts: PLACED_MS }));
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("API accounts & reset", () => {
  it("GET /accounts returns base 1B and derivatives 500M, period 1, resettable now (BR-30)", async () => {
    const { cookie } = await createUserCookie("u1");
    const response = await call("GET", "/accounts", { cookie });
    expect(response.statusCode).toBe(HTTP.ok);
    const { accounts } = response.json() as { accounts: Array<Record<string, unknown>> };
    expect(accounts).toHaveLength(EXPECTED_ACCOUNTS_COUNT);
    expect(accounts.find((account) => account["kind"] === "base")).toMatchObject({
      periodNo: 1,
      initialCash: BASE_INITIAL_CASH,
      status: "active",
      closedAt: null,
    });
    expect(accounts.find((account) => account["kind"] === "derivatives")).toMatchObject({
      periodNo: 1,
      initialCash: DERIVATIVES_INITIAL_CASH,
      status: "active",
    });
  });

  it("POST /accounts/:id/reset -> 201 period 2; old period read-only; open order cancelled and published (BR-31)", async () => {
    const { userId, cookie } = await createUserCookie("u2");
    const { base } = await ensurePersonalAccounts(db, { userId, now: new Date(marketNowMs) });
    const placeResponse = await call("POST", `/accounts/${base.id}/orders`, {
      cookie,
      body: { clientOrderId: "r-1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    expect(placeResponse.statusCode).toBe(HTTP.created);

    const sub = new Redis(TEST_VALKEY_URL);
    const events: string[] = [];
    sub.on("message", (_ch, message) => events.push(message));
    await sub.subscribe(`user:${userId}`);
    await waitForSubscriber(redis, `user:${userId}`);

    const resetResponse = await call("POST", `/accounts/${base.id}/reset`, { cookie });
    expect(resetResponse.statusCode).toBe(HTTP.created);
    expect(resetResponse.json()).toMatchObject({
      account: { periodNo: 2, initialCash: BASE_INITIAL_CASH, status: "active" },
    });

    const oldDetail = await call("GET", `/accounts/${base.id}`, { cookie });
    expect(oldDetail.statusCode).toBe(HTTP.ok);
    expect(oldDetail.json()).toMatchObject({ status: "closed" });

    const orderOnClosed = await call("POST", `/accounts/${base.id}/orders`, {
      cookie,
      body: { clientOrderId: "r-2", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    expect(orderOnClosed.statusCode).toBe(HTTP.conflict);
    expect(orderOnClosed.json()).toMatchObject({ code: "ACCOUNT_STATUS_INACTIVE" });

    expect(events.some((message) => message.includes("order_changed") && message.includes("cancelled"))).toBe(true);
    await sub.quit();
  });
});

describe("API account reset cooldown", () => {

  it("a second reset within 7 days -> 429 ACCOUNT_RESET_TOO_SOON; 7 days later -> 201", async () => {
    const { userId, cookie } = await createUserCookie("u3");
    const { base } = await ensurePersonalAccounts(db, { userId, now: new Date(marketNowMs) });
    const r1 = await call("POST", `/accounts/${base.id}/reset`, { cookie });
    const p2Id = (r1.json() as { account: { id: string } }).account.id;

    const tooSoon = await call("POST", `/accounts/${p2Id}/reset`, { cookie });
    expect(tooSoon.statusCode).toBe(HTTP.tooMany);
    expect(tooSoon.json()).toMatchObject({ code: "ACCOUNT_RESET_TOO_SOON" });

    wallNowMs += SEVEN_DAYS_MS;
    const ok = await call("POST", `/accounts/${p2Id}/reset`, { cookie });
    expect(ok.statusCode).toBe(HTTP.created);
    expect(ok.json()).toMatchObject({ account: { periodNo: 3 } });
  });
});

describe("API account detail positions & CW LTD", () => {
  it("account detail lists pending lots with T+2 dates and delisted lastClose", async () => {
    const { userId, cookie } = await createUserCookie("u4");
    const { base } = await ensurePersonalAccounts(db, { userId, now: new Date(marketNowMs) });
    await db.transaction().execute(async (trx) => {
      await postJournal(trx, {
        accountId: base.id,
        kind: "order_fill",
        refType: "account",
        refId: base.id,
        tradingDate: TRADE_DATE,
        occurredAt: new Date(marketNowMs),
        idempotencyKey: `s6a-pending-${base.id}`,
        postings: [
          { accountId: base.id, bucket: "sec.pending", unit: STOCK_SYM, amount: 100, availableOn: T2_DATE },
          { accountId: base.id, bucket: "sec.available", unit: DELISTED_SYM, amount: 100, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: STOCK_SYM, amount: -100, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: DELISTED_SYM, amount: -100, availableOn: null },
        ],
      });
    });

    const detail = await call("GET", `/accounts/${base.id}`, { cookie });
    expect(detail.statusCode).toBe(HTTP.ok);
    const positions = (detail.json() as { positions: Array<Record<string, unknown>> }).positions;
    expect(positions.find((p) => p["symbol"] === STOCK_SYM)).toMatchObject({
      pendingLots: [{ quantity: 100, availableOn: T2_DATE }],
    });
    expect(positions.find((p) => p["symbol"] === DELISTED_SYM)).toMatchObject({
      instrumentStatus: "delisted",
      lastClose: 12300,
    });
  });

  it("a CW past its last trading date -> 422 ORDER_INSTRUMENT_NOT_TRADABLE", async () => {
    const { userId, cookie } = await createUserCookie("u5");
    const { base } = await ensurePersonalAccounts(db, { userId, now: new Date(marketNowMs) });
    const res = await call("POST", `/accounts/${base.id}/orders`, {
      cookie,
      body: { clientOrderId: "cw-ltd", symbol: CW_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 2000 },
    });
    expect(res.statusCode).toBe(HTTP.unprocessable);
    expect(res.json()).toMatchObject({ code: "ORDER_INSTRUMENT_NOT_TRADABLE" });
  });
});
