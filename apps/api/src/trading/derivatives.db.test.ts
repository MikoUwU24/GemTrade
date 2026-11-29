import { closeDb, createDb } from "@gemtrade/db";
import { derivativesPolicy } from "@gemtrade/trading-core";
import {
  createTestFutureContract,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  loadFuturesContract,
  loadRuleSet,
  lockAccount,
  lockFuturesPosition,
  postJournal,
  reconcileAccount,
  saveFuturesPositionPrices,
} from "@gemtrade/trading-store";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-deriv-s6.example";
const PREFIX = "S6D";
const FUT_SYM = `${PREFIX}F1`;
const FALLEN_SYM = `${PREFIX}F2`;
const FALLEN_REF = 10_000;
const FALLEN_LONG_QTY = 10;
const FALLEN_MARGIN_AVAILABLE = 29_689_500;
const OVER_FALLEN_MARGIN_QTY = 2;
const STOCK_SYM = `${PREFIX}S1`;
const TRADE_DATE = "2026-11-23";
const PLACED_MS = Date.parse("2026-11-23T03:05:30.000Z");
const HTTP = { ok: 200, created: 201, unprocessable: 422 } as const;
const FUT_REF_PRICE = 13_000;
const CONCURRENT_QTY = 12;
const FULL_MARGIN_QTY = 22;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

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
      last_seen_at: clock.now(),
      created_at: clock.now(),
      ip: "10.0.0.1",
    })
    .execute();
  return { userId, cookie: `gt_session=${token}` };
}

async function seedLongPosition(input: {
  readonly accountId: string;
  readonly quantity: number;
  readonly symbol?: string;
  readonly price?: number;
}) {
  const symbol = input.symbol ?? FUT_SYM;
  const contract = await loadFuturesContract(db, symbol);
  const rules = await loadRuleSet(db, TRADE_DATE);
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    const position = await lockFuturesPosition(trx, { accountId: input.accountId, symbol });
    const outcome = derivativesPolicy.fillPostings({
      accountId: input.accountId,
      symbol,
      side: "buy",
      fill: { quantity: input.quantity, price: input.price ?? FUT_REF_PRICE },
      position,
      contract: contract!,
      rules: rules.futures,
    });
    await postJournal(trx, {
      accountId: input.accountId,
      kind: "order_fill",
      refType: "account",
      refId: input.accountId,
      tradingDate: TRADE_DATE,
      occurredAt: clock.now(),
      idempotencyKey: `seed-long:${input.accountId}:${symbol}`,
      postings: outcome.postings,
    });
    await saveFuturesPositionPrices(trx, { accountId: input.accountId, symbol, position: outcome.next });
  });
}

beforeAll(async () => {
  clock = new FakeClock(new Date(PLACED_MS));
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => clock.now(),
    marketClock: () => clock.now(),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestFutureContract(db, { symbol: FUT_SYM, lastTradingDate: "2026-12-17" });
  await createTestFutureContract(db, { symbol: FALLEN_SYM, lastTradingDate: "2026-12-17" });
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: FUT_SYM, trading_date: TRADE_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
      { symbol: FALLEN_SYM, trading_date: TRADE_DATE, ref: FALLEN_REF, ceil: 10_700, floor: 9_300, source: "dnse" },
      { symbol: STOCK_SYM, trading_date: TRADE_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "dnse" },
    ])
    .execute();
});

beforeEach(async () => {
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await redis.hset(
    "sys:state",
    "phase:DERIVATIVES",
    JSON.stringify({ phase: "CONT", ts: PLACED_MS }),
    "phase:HOSE",
    JSON.stringify({ phase: "CLOSED", ts: PLACED_MS }),
  );
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("API derivatives orders & margin", () => {
  it("long 1 LO @ 1,300.0 -> 201 and detail margin 22,100,000 / 477,900,000 (BR-52)", async () => {
    const { userId, cookie } = await createUserCookie("d1");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: clock.now() });
    const response = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "d-1", symbol: FUT_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: FUT_REF_PRICE },
    });
    expect(response.statusCode).toBe(HTTP.created);
    const detail = await call("GET", `/accounts/${derivatives.id}`, { cookie });
    expect(detail.json()).toMatchObject({
      kind: "derivatives",
      margin: { netAsset: 500_000_000, marginInUse: 22_100_000, marginAvailable: 477_900_000 },
    });
    expect(await reconcileAccount(db, derivatives.id)).toEqual([]);
  });

  it("23 contracts -> 422 ORDER_MARGIN_INSUFFICIENT; 22 -> 201", async () => {
    const { userId, cookie } = await createUserCookie("d2");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: clock.now() });
    const over = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "d-23", symbol: FUT_SYM, side: "buy", type: "LO", quantity: 23, limitPrice: FUT_REF_PRICE },
    });
    expect(over.statusCode).toBe(HTTP.unprocessable);
    expect(over.json()).toMatchObject({ code: "ORDER_MARGIN_INSUFFICIENT" });

    const fit = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "d-22", symbol: FUT_SYM, side: "buy", type: "LO", quantity: 22, limitPrice: FUT_REF_PRICE },
    });
    expect(fit.statusCode).toBe(HTTP.created);
  });

  it("concurrent opening orders cannot exceed margin (Review Focus 4)", async () => {
    const { userId, cookie } = await createUserCookie("d3");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: clock.now() });
    const placeLo = (quantity: number, limitPrice: number, clientOrderId: string) =>
      call("POST", `/accounts/${derivatives.id}/orders`, {
        cookie,
        body: { clientOrderId, symbol: FUT_SYM, side: "buy", type: "LO", quantity, limitPrice },
      });
    const [first, second] = await Promise.all([
      placeLo(CONCURRENT_QTY, FUT_REF_PRICE, "x1"),
      placeLo(CONCURRENT_QTY, FUT_REF_PRICE, "x2"),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([HTTP.created, HTTP.unprocessable]);
  });
});

describe("API derivatives stacked closing orders", () => {
  it("long 22: the first SELL 22 closes for free, stacked SELL 22s need margin -> 422 (BR-52)", async () => {
    const { userId, cookie } = await createUserCookie("d5");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: clock.now() });
    await seedLongPosition({ accountId: derivatives.id, quantity: FULL_MARGIN_QTY });
    const sell = (clientOrderId: string) =>
      call("POST", `/accounts/${derivatives.id}/orders`, {
        cookie,
        body: { clientOrderId, symbol: FUT_SYM, side: "sell", type: "LO", quantity: FULL_MARGIN_QTY, limitPrice: FUT_REF_PRICE },
      });

    const first = await sell("close-1");
    const second = await sell("close-2");
    const third = await sell("close-3");

    expect(first.statusCode).toBe(HTTP.created);
    expect([second.statusCode, third.statusCode]).toEqual([HTTP.unprocessable, HTTP.unprocessable]);
    expect([second.json(), third.json()]).toMatchObject([
      { code: "ORDER_MARGIN_INSUFFICIENT" },
      { code: "ORDER_MARGIN_INSUFFICIENT" },
    ]);
    expect(await reconcileAccount(db, derivatives.id)).toEqual([]);
  });
});

describe("API derivatives mark price without a quote (Ruling 11)", () => {
  it("placement values positions at today's reference price, like the account screen", async () => {
    const { userId, cookie } = await createUserCookie("d6");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: clock.now() });
    await seedLongPosition({ accountId: derivatives.id, quantity: FALLEN_LONG_QTY, symbol: FALLEN_SYM, price: FUT_REF_PRICE });

    const detail = await call("GET", `/accounts/${derivatives.id}`, { cookie });
    expect(detail.json()).toMatchObject({ margin: { marginAvailable: FALLEN_MARGIN_AVAILABLE } });

    const placeBuy = (clientOrderId: string, quantity: number) =>
      call("POST", `/accounts/${derivatives.id}/orders`, {
        cookie,
        body: { clientOrderId, symbol: FALLEN_SYM, side: "buy", type: "LO", quantity, limitPrice: FALLEN_REF },
      });
    const tooMany = await placeBuy("fallen-2", OVER_FALLEN_MARGIN_QTY);
    expect(tooMany.statusCode).toBe(HTTP.unprocessable);
    expect(tooMany.json()).toMatchObject({ code: "ORDER_MARGIN_INSUFFICIENT" });
    expect((await placeBuy("fallen-1", 1)).statusCode).toBe(HTTP.created);
  });
});

describe("API derivatives order validation & cancel", () => {

  it("ATO on futures -> ORDER_TYPE_NOT_SUPPORTED; cross-account kind -> ORDER_INSTRUMENT_NOT_TRADABLE; cancel -> no journal", async () => {
    const { userId, cookie } = await createUserCookie("d4");
    const { base, derivatives } = await ensurePersonalAccounts(db, { userId, now: clock.now() });

    const ato = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "d-ato", symbol: FUT_SYM, side: "buy", type: "ATO", quantity: 1 },
    });
    expect(ato.statusCode).toBe(HTTP.unprocessable);
    expect(ato.json()).toMatchObject({ code: "ORDER_TYPE_NOT_SUPPORTED" });

    const stockOnDeriv = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "d-stk", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 45_000 },
    });
    expect(stockOnDeriv.statusCode).toBe(HTTP.unprocessable);
    expect(stockOnDeriv.json()).toMatchObject({ code: "ORDER_INSTRUMENT_NOT_TRADABLE" });

    const futOnBase = await call("POST", `/accounts/${base.id}/orders`, {
      cookie,
      body: { clientOrderId: "b-fut", symbol: FUT_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: FUT_REF_PRICE },
    });
    expect(futOnBase.statusCode).toBe(HTTP.unprocessable);
    expect(futOnBase.json()).toMatchObject({ code: "ORDER_INSTRUMENT_NOT_TRADABLE" });

    const placed = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "d-cxl", symbol: FUT_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: FUT_REF_PRICE },
    });
    const orderId = (placed.json() as { id: string }).id;
    const cancelled = await call("POST", `/accounts/${derivatives.id}/orders/${orderId}/cancel`, { cookie });
    expect(cancelled.statusCode).toBe(HTTP.ok);
    expect(cancelled.json()).toMatchObject({ status: "cancelled" });
    const orderJournals = await db
      .selectFrom("ledger_journals")
      .select("id")
      .where("account_id", "=", derivatives.id)
      .where("ref_id", "=", orderId)
      .execute();
    expect(orderJournals).toEqual([]);
    expect(await reconcileAccount(db, derivatives.id)).toEqual([]);
  });
});
