import { INTERNATIONAL_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  postJournal,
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
const DOMAIN = "api-intl-s15.example";
const PREFIX = "S15I";
const US_SYM = `${PREFIX}AAPL.US`;
const US_DOTTED_SYM = `${PREFIX}BRK.B.US`;
const US_OUT_SYM = `${PREFIX}OUT.US`;
const US_DELISTED_SYM = `${PREFIX}DEL.US`;
const VN_SYM = `${PREFIX}VN`;
const OPEN_INTL_PATH = "/trading/accounts/international";
const TEST_SOURCE = "test-s15-api";
const MARKET_STATUS_KEY = "market:us:status";
const MARKET_LAST_OK_KEY = "market:us:last_ok";
const RECENT_LAST_OK = "2026-11-27T17:58:00Z";
const STALE_LAST_OK = "2026-11-27T17:28:59Z";
const BUCKET_CASH_AVAILABLE = "cash.available";
const BUCKET_SYS_MARKET = "sys.market";

// 2026-11-27 (day after Thanksgiving): NYSE/NASDAQ early close at 18:00 UTC (13:00 ET).
const EARLY_CLOSE_DATE = "2026-11-27";
const US_OPEN_ISO = "2026-11-27T14:30:00.000Z";
const US_EARLY_CLOSE_ISO = "2026-11-27T18:00:00.000Z";
const IN_SESSION_MS = Date.parse("2026-11-27T17:59:00.000Z");
const AFTER_EARLY_CLOSE_MS = Date.parse("2026-11-27T18:01:00.000Z");
const FRESH_AS_OF = "2026-11-27T17:45:00Z";
const FX_TS = new Date("2026-11-27T17:00:00.000Z");
const DAYS_PER_WEEK = 7;
const MS_PER_DAY = 86_400_000;
const SEVEN_DAYS_MS = DAYS_PER_WEEK * MS_PER_DAY;
const AAPL_PRICE = 20_000; // $200.00 in USD cents
const BRK_PRICE = 45_000; // $450.00 in USD cents
const OUT_PRICE = 15_000;
const TEN_SHARES = 10;
const FIVE_SHARES = 5;
const EUR_NAV_GRANT = 10_000;
const EUR_NAV_USD_EQUIV = 11_000;
const EUR_GRANT = 50_000_000;
const EUR_FX_HOLD = 10_000;
const EXPECTED_MKT_HOLD_5 = 105_000;
const HTTP = { ok: 200, created: 201, conflict: 409, unprocessable: 422, tooMany: 429 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let wallNowMs = IN_SESSION_MS;
let marketNowMs = IN_SESSION_MS;
let previousEarlyCloseRow:
  | {
      is_trading_day: boolean;
      opens_at: Date | null;
      closes_at: Date | null;
      source: string;
    }
  | undefined;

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
      last_seen_at: new Date(wallNowMs),
      created_at: new Date(wallNowMs),
      ip: "10.0.0.1",
    })
    .execute();
  return { userId, cookie: `gt_session=${token}` };
}

async function openInternationalForUser(cookie: string): Promise<string> {
  const response = await call("POST", OPEN_INTL_PATH, { cookie });
  expect(response.statusCode).toBe(HTTP.created);
  return (response.json() as { account: { id: string } }).account.id;
}

async function cleanupTestData(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("watchlist_items").where("symbol", "in", [US_SYM, US_DOTTED_SYM, US_OUT_SYM, VN_SYM]).execute();
  await db.deleteFrom("instrument_groups").where("symbol", "in", [US_SYM, US_DOTTED_SYM, US_OUT_SYM]).execute();
  await db.deleteFrom("latest_prices").where("symbol", "in", [US_SYM, US_DOTTED_SYM, US_OUT_SYM]).execute();
  await db.deleteFrom("fx_rates").where("source", "=", TEST_SOURCE).execute();
  await deleteTestInstruments(db, PREFIX);
}

async function seedUsCalendarRow(): Promise<void> {
  previousEarlyCloseRow = await db
    .selectFrom("trading_calendar")
    .select(["is_trading_day", "opens_at", "closes_at", "source"])
    .where("market", "=", "us")
    .where("date", "=", EARLY_CLOSE_DATE)
    .executeTakeFirst();

  await db
    .insertInto("trading_calendar")
    .values({
      market: "us",
      date: EARLY_CLOSE_DATE,
      is_trading_day: true,
      opens_at: new Date(US_OPEN_ISO),
      closes_at: new Date(US_EARLY_CLOSE_ISO),
      source: TEST_SOURCE,
    })
    .onConflict((oc) =>
      oc.columns(["market", "date"]).doUpdateSet({
        is_trading_day: true,
        opens_at: new Date(US_OPEN_ISO),
        closes_at: new Date(US_EARLY_CLOSE_ISO),
        source: TEST_SOURCE,
      }),
    )
    .execute();
}

async function seedTestInstruments(): Promise<void> {
  await db
    .insertInto("instruments")
    .values([
      { symbol: US_SYM, exchange: "NASDAQ", name: "S15 Apple", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" },
      { symbol: US_DOTTED_SYM, exchange: "NYSE", name: "S15 Berkshire B", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" },
      { symbol: US_OUT_SYM, exchange: "NASDAQ", name: "S15 Removed", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" },
      { symbol: US_DELISTED_SYM, exchange: "NYSE", name: "S15 Delisted", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "delisted" },
    ])
    .execute();
  await createTestInstrument(db, { symbol: VN_SYM, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("instrument_groups")
    .values([
      { code: "US_UNIVERSE", symbol: US_SYM },
      { code: "US_UNIVERSE", symbol: US_DOTTED_SYM },
      { code: "US_REALTIME", symbol: US_SYM },
    ])
    .execute();
  await db
    .insertInto("reference_prices")
    .values({ symbol: VN_SYM, trading_date: EARLY_CLOSE_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "test" })
    .execute();
  await db
    .insertInto("latest_prices")
    .values([
      { symbol: US_SYM, close: AAPL_PRICE, ts: new Date(IN_SESSION_MS) },
      { symbol: US_DOTTED_SYM, close: BRK_PRICE, ts: new Date(IN_SESSION_MS) },
    ])
    .execute();
}

async function seedPendingFxOrder(accountId: string): Promise<string> {
  return db.transaction().execute(async (trx) => {
    await postJournal(trx, {
      accountId,
      kind: "corporate_action",
      refType: "account",
      refId: accountId,
      tradingDate: EARLY_CLOSE_DATE,
      occurredAt: new Date(IN_SESSION_MS),
      idempotencyKey: `rst-eur:${accountId}`,
      postings: [
        { accountId, bucket: BUCKET_CASH_AVAILABLE, unit: "EUR", amount: EUR_FX_HOLD, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: BUCKET_SYS_MARKET, unit: "EUR", amount: -EUR_FX_HOLD, availableOn: null },
      ],
    });
    const fx = await trx
      .insertInto("fx_orders")
      .values({
        account_id: accountId,
        client_order_id: "rst-fx-1",
        from_currency: "EUR",
        to_currency: "USD",
        amount_from: EUR_FX_HOLD,
        placed_at: new Date(IN_SESSION_MS),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await postJournal(trx, {
      accountId,
      kind: "fx_hold",
      refType: "fx_order",
      refId: fx.id,
      tradingDate: EARLY_CLOSE_DATE,
      occurredAt: new Date(IN_SESSION_MS),
      idempotencyKey: `fx_hold:${fx.id}`,
      postings: [
        { accountId, bucket: BUCKET_CASH_AVAILABLE, unit: "EUR", amount: -EUR_FX_HOLD, availableOn: null },
        { accountId, bucket: "cash.held", unit: "EUR", amount: EUR_FX_HOLD, availableOn: null },
      ],
    });
    return fx.id;
  });
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
  await cleanupTestData();
  await seedUsCalendarRow();
  await seedTestInstruments();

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
});

beforeEach(async () => {
  wallNowMs = IN_SESSION_MS;
  marketNowMs = IN_SESSION_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await redis.set(MARKET_STATUS_KEY, "open");
  await redis.set(MARKET_LAST_OK_KEY, RECENT_LAST_OK);
  await redis.hset(`fresh:${US_SYM}`, { class: "realtime", asOf: FRESH_AS_OF });
  await redis.hset(`fresh:${US_DOTTED_SYM}`, { class: "delayed", asOf: FRESH_AS_OF });
  await redis.hset("sys:state", "phase:HOSE", JSON.stringify({ phase: "CONT", ts: IN_SESSION_MS }));
  await db.deleteFrom("fx_rates").where("source", "=", TEST_SOURCE).execute();
  await db
    .insertInto("latest_prices")
    .values({ symbol: US_SYM, close: AAPL_PRICE, ts: new Date(IN_SESSION_MS) })
    .onConflict((oc) => oc.column("symbol").doUpdateSet({ close: AAPL_PRICE, ts: new Date(IN_SESSION_MS) }))
    .execute();
});

afterAll(async () => {
  await app.close();
  await cleanupTestData();
  if (previousEarlyCloseRow === undefined) {
    await db
      .deleteFrom("trading_calendar")
      .where("market", "=", "us")
      .where("date", "=", EARLY_CLOSE_DATE)
      .execute();
  } else {
    await db
      .updateTable("trading_calendar")
      .set(previousEarlyCloseRow)
      .where("market", "=", "us")
      .where("date", "=", EARLY_CLOSE_DATE)
      .execute();
  }
  await redis.flushdb();
  await redis.quit();
  await closeDb(db);
});

describe("POST /api/v1/trading/accounts/international", () => {
  it("opens international account with 10,000,000 USD cents, EUR/GBP/JPY at 0, balanced ledger; second call returns 409", async () => {
    const { cookie } = await createUserCookie("open-1");
    const first = await call("POST", OPEN_INTL_PATH, { cookie });
    expect(first.statusCode).toBe(HTTP.created);
    const body = first.json() as {
      account: { id: string; kind: string; wallets: Array<{ currency: string; available: number; held: number }>; navUsdCents: number };
    };
    expect(body.account.kind).toBe("international");
    expect(body.account.wallets).toEqual([
      { currency: "USD", available: INTERNATIONAL_INITIAL_CASH, held: 0 },
      { currency: "EUR", available: 0, held: 0 },
      { currency: "GBP", available: 0, held: 0 },
      { currency: "JPY", available: 0, held: 0 },
    ]);
    expect(body.account.navUsdCents).toBe(INTERNATIONAL_INITIAL_CASH);
    expect(await reconcileAccount(db, body.account.id)).toEqual([]);

    const second = await call("POST", OPEN_INTL_PATH, { cookie });
    expect(second.statusCode).toBe(HTTP.conflict);
    expect(second.json()).toMatchObject({ code: "ACCOUNT_INTERNATIONAL_EXISTS" });

    const detail = await call("GET", `/accounts/${body.account.id}`, { cookie });
    expect(detail.statusCode).toBe(HTTP.ok);
    expect(detail.json()).toMatchObject({
      id: body.account.id,
      kind: "international",
      status: "active",
      periodNo: 1,
      initialCash: INTERNATIONAL_INITIAL_CASH,
      wallets: body.account.wallets,
      navUsdCents: INTERNATIONAL_INITIAL_CASH,
      positions: [],
      marketStatus: "open",
    });
  });

  it("handles concurrent POST /trading/accounts/international atomically (1 created, rest 409)", async () => {
    const { cookie } = await createUserCookie("open-race");
    const responses = await Promise.all([
      call("POST", OPEN_INTL_PATH, { cookie }),
      call("POST", OPEN_INTL_PATH, { cookie }),
      call("POST", OPEN_INTL_PATH, { cookie }),
      call("POST", OPEN_INTL_PATH, { cookie }),
    ]);
    const codes = responses.map((res) => res.statusCode).sort((left, right) => left - right);
    expect(codes).toEqual([HTTP.created, HTTP.conflict, HTTP.conflict, HTTP.conflict]);
  });
});

describe("GET international account detail & navUsdCents", () => {
  it("computes navUsdCents from multi-currency wallets via fx_rates (no floats) and US positions, plus marketStatus", async () => {
    const { cookie } = await createUserCookie("nav-1");
    const accountId = await openInternationalForUser(cookie);

    await db
      .insertInto("fx_rates")
      .values([
        { pair: "EURUSD", ts: FX_TS, rate: "1.10000000", source: TEST_SOURCE },
        { pair: "GBPUSD", ts: FX_TS, rate: "1.25000000", source: TEST_SOURCE },
        { pair: "USDJPY", ts: FX_TS, rate: "150.00000000", source: TEST_SOURCE },
      ])
      .execute();

    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId,
        kind: "corporate_action",
        refType: "account",
        refId: accountId,
        tradingDate: EARLY_CLOSE_DATE,
        occurredAt: new Date(IN_SESSION_MS),
        idempotencyKey: `nav-seed:${accountId}`,
        postings: [
          { accountId, bucket: BUCKET_CASH_AVAILABLE, unit: "EUR", amount: EUR_NAV_GRANT, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: BUCKET_SYS_MARKET, unit: "EUR", amount: -EUR_NAV_GRANT, availableOn: null },
          { accountId, bucket: "sec.available", unit: US_SYM, amount: TEN_SHARES, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: BUCKET_SYS_MARKET, unit: US_SYM, amount: -TEN_SHARES, availableOn: null },
        ],
      }),
    );

    await redis.set(MARKET_STATUS_KEY, "degraded");
    const detail = await call("GET", `/accounts/${accountId}`, { cookie });
    expect(detail.statusCode).toBe(HTTP.ok);
    const expectedNav = INTERNATIONAL_INITIAL_CASH + EUR_NAV_USD_EQUIV + TEN_SHARES * AAPL_PRICE;
    expect(detail.json()).toMatchObject({ kind: "international", navUsdCents: expectedNav, marketStatus: "degraded" });
    expect(detail.json().wallets).toEqual([
      { currency: "USD", available: INTERNATIONAL_INITIAL_CASH, held: 0 },
      { currency: "EUR", available: EUR_NAV_GRANT, held: 0 },
      { currency: "GBP", available: 0, held: 0 },
      { currency: "JPY", available: 0, held: 0 },
    ]);
  });
});

describe("US order acceptance & cancellation", () => {
  it("accepts LO buy on AAPL.US and dotted BRK.B.US during US session, holds USD, cancels cleanly", async () => {
    const { cookie } = await createUserCookie("us-lo");
    const accountId = await openInternationalForUser(cookie);

    const buyResponse = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "us-lo-1", symbol: US_SYM, side: "buy", type: "LO", quantity: TEN_SHARES, limitPrice: AAPL_PRICE },
    });
    expect(buyResponse.statusCode).toBe(HTTP.created);
    const order = buyResponse.json() as { id: string; status: string; tradingDate: string };
    expect(order).toMatchObject({ status: "open", tradingDate: EARLY_CLOSE_DATE });

    const expectedHold = TEN_SHARES * AAPL_PRICE;
    const afterBuy = await call("GET", `/accounts/${accountId}`, { cookie });
    expect(afterBuy.json().wallets[0]).toEqual({
      currency: "USD",
      available: INTERNATIONAL_INITIAL_CASH - expectedHold,
      held: expectedHold,
    });
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    const dottedBuy = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "us-brk-1", symbol: US_DOTTED_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: BRK_PRICE },
    });
    expect(dottedBuy.statusCode).toBe(HTTP.created);

    const cancelResponse = await call("POST", `/accounts/${accountId}/orders/${order.id}/cancel`, { cookie });
    expect(cancelResponse.statusCode).toBe(HTTP.ok);
    expect(cancelResponse.json()).toMatchObject({ status: "cancelled" });
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    const listed = await call("GET", `/accounts/${accountId}/orders`, { cookie });
    expect(listed.statusCode).toBe(HTTP.ok);
    expect((listed.json() as { orders: Array<{ id: string }> }).orders.map((item) => item.id)).toContain(order.id);
  });
});

describe("US MKT orders & latest_prices hold", () => {
  it("MKT buy uses latest_prices close with mktHoldBps, and rejects ORDER_PRICE_LOST when latest_prices missing", async () => {
    const { cookie } = await createUserCookie("us-mkt");
    const accountId = await openInternationalForUser(cookie);

    const mktOk = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "us-mkt-1", symbol: US_SYM, side: "buy", type: "MKT", quantity: FIVE_SHARES },
    });
    expect(mktOk.statusCode).toBe(HTTP.created);
    const detail = await call("GET", `/accounts/${accountId}`, { cookie });
    expect(detail.json().wallets[0]).toEqual({
      currency: "USD",
      available: INTERNATIONAL_INITIAL_CASH - EXPECTED_MKT_HOLD_5,
      held: EXPECTED_MKT_HOLD_5,
    });
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    await db.deleteFrom("latest_prices").where("symbol", "=", US_SYM).execute();
    const mktNoPrice = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "us-mkt-2", symbol: US_SYM, side: "buy", type: "MKT", quantity: FIVE_SHARES },
    });
    expect(mktNoPrice.statusCode).toBe(HTTP.unprocessable);
    expect(mktNoPrice.json()).toMatchObject({ code: "ORDER_PRICE_LOST" });
  });
});

describe("US order RF5 & RF7 guards", () => {
  it("RF5: 2026-11-27 early close at 18:00 UTC rejects order at 18:01 UTC with ORDER_SESSION_CLOSED", async () => {
    const { cookie } = await createUserCookie("rf5");
    const accountId = await openInternationalForUser(cookie);

    marketNowMs = AFTER_EARLY_CLOSE_MS;
    const response = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "rf5-1", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_SESSION_CLOSED" });
  });

  it("RF7 (API): market:us:status=degraded -> ORDER_MARKET_DEGRADED; fresh:{sym}.class=lost -> ORDER_PRICE_LOST", async () => {
    const { cookie } = await createUserCookie("rf7");
    const accountId = await openInternationalForUser(cookie);

    await redis.set(MARKET_STATUS_KEY, "degraded");
    const degraded = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "rf7-deg", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(degraded.statusCode).toBe(HTTP.unprocessable);
    expect(degraded.json()).toMatchObject({ code: "ORDER_MARKET_DEGRADED" });

    await redis.set(MARKET_STATUS_KEY, "open");
    await redis.del(`fresh:${US_SYM}`);
    await redis.hset(`fresh:${US_SYM}`, "class", "lost");
    const lost = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "rf7-lost", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(lost.statusCode).toBe(HTTP.unprocessable);
    expect(lost.json()).toMatchObject({ code: "ORDER_PRICE_LOST" });
  });
});

describe("US degraded mode without a live producer (I3, BR-176)", () => {
  it("rejects with ORDER_MARKET_DEGRADED and reports degraded when market:us:last_ok is 30 min old in session, though the status key still says open", async () => {
    const { cookie } = await createUserCookie("i3");
    const accountId = await openInternationalForUser(cookie);

    await redis.set(MARKET_LAST_OK_KEY, STALE_LAST_OK);
    const rejected = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "i3-stale", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(rejected.statusCode).toBe(HTTP.unprocessable);
    expect(rejected.json()).toMatchObject({ code: "ORDER_MARKET_DEGRADED" });
    expect((await call("GET", `/accounts/${accountId}`, { cookie })).json()).toMatchObject({ marketStatus: "degraded" });

    await redis.del(MARKET_STATUS_KEY, MARKET_LAST_OK_KEY);
    const neverStarted = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "i3-missing", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(neverStarted.json()).toMatchObject({ code: "ORDER_MARKET_DEGRADED" });

    await redis.set(MARKET_LAST_OK_KEY, RECENT_LAST_OK);
    const accepted = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "i3-ok", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(accepted.statusCode).toBe(HTTP.created);
  });
});

describe("US order RF12 guard", () => {
  it("RF12: buy with USD=0 and plenty of EUR is rejected ORDER_CASH_INSUFFICIENT (no auto-exchange)", async () => {
    const { cookie } = await createUserCookie("rf12");
    const accountId = await openInternationalForUser(cookie);

    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId,
        kind: "corporate_action",
        refType: "account",
        refId: accountId,
        tradingDate: EARLY_CLOSE_DATE,
        occurredAt: new Date(IN_SESSION_MS),
        idempotencyKey: `rf12-setup:${accountId}`,
        postings: [
          { accountId, bucket: BUCKET_CASH_AVAILABLE, unit: "USD", amount: -INTERNATIONAL_INITIAL_CASH, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: BUCKET_SYS_MARKET, unit: "USD", amount: INTERNATIONAL_INITIAL_CASH, availableOn: null },
          { accountId, bucket: BUCKET_CASH_AVAILABLE, unit: "EUR", amount: EUR_GRANT, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: BUCKET_SYS_MARKET, unit: "EUR", amount: -EUR_GRANT, availableOn: null },
        ],
      }),
    );

    const response = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "rf12-buy", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_CASH_INSUFFICIENT" });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

const MAX_ORDER_QTY = 1_000_000;
const UNSAFE_LIMIT_CENTS = 9_000_000_000_000;

describe("US order value past a safe integer (C-F3)", () => {
  it("rejects an LO buy whose hold overflows 2^53 cents with 422 ORDER_CASH_INSUFFICIENT, not 500", async () => {
    const { cookie } = await createUserCookie("cf3");
    const accountId = await openInternationalForUser(cookie);

    const response = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "cf3-buy", symbol: US_SYM, side: "buy", type: "LO", quantity: MAX_ORDER_QTY, limitPrice: UNSAFE_LIMIT_CENTS },
    });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_CASH_INSUFFICIENT" });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US order RF13 guard", () => {
  it("RF13: symbol outside US_UNIVERSE rejects buy with ORDER_INSTRUMENT_OUT_OF_BASKET but accepts sell of held position", async () => {
    const { cookie } = await createUserCookie("rf13");
    const accountId = await openInternationalForUser(cookie);

    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId,
        kind: "order_fill",
        refType: "account",
        refId: accountId,
        tradingDate: EARLY_CLOSE_DATE,
        occurredAt: new Date(IN_SESSION_MS),
        idempotencyKey: `rf13-pos:${accountId}`,
        postings: [
          { accountId, bucket: "sec.available", unit: US_OUT_SYM, amount: FIVE_SHARES, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: BUCKET_SYS_MARKET, unit: US_OUT_SYM, amount: -FIVE_SHARES, availableOn: null },
        ],
      }),
    );

    const buyOut = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "rf13-buy", symbol: US_OUT_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: OUT_PRICE },
    });
    expect(buyOut.statusCode).toBe(HTTP.unprocessable);
    expect(buyOut.json()).toMatchObject({ code: "ORDER_INSTRUMENT_OUT_OF_BASKET" });

    const sellOut = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "rf13-sell", symbol: US_OUT_SYM, side: "sell", type: "LO", quantity: FIVE_SHARES, limitPrice: OUT_PRICE },
    });
    expect(sellOut.statusCode).toBe(HTTP.created);
    expect(sellOut.json()).toMatchObject({ status: "open", side: "sell" });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US delisted symbol (BR-171, BR-50)", () => {
  it("rejects a sell of a held delisted US symbol with ORDER_INSTRUMENT_NOT_TRADABLE", async () => {
    const { cookie } = await createUserCookie("br171-delisted");
    const accountId = await openInternationalForUser(cookie);
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId,
        kind: "order_fill",
        refType: "account",
        refId: accountId,
        tradingDate: EARLY_CLOSE_DATE,
        occurredAt: new Date(IN_SESSION_MS),
        idempotencyKey: `br171-pos:${accountId}`,
        postings: [
          { accountId, bucket: "sec.available", unit: US_DELISTED_SYM, amount: FIVE_SHARES, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: BUCKET_SYS_MARKET, unit: US_DELISTED_SYM, amount: -FIVE_SHARES, availableOn: null },
        ],
      }),
    );

    const sell = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "br171-sell", symbol: US_DELISTED_SYM, side: "sell", type: "LO", quantity: FIVE_SHARES, limitPrice: OUT_PRICE },
    });
    expect(sell.statusCode).toBe(HTTP.unprocessable);
    expect(sell.json()).toMatchObject({ code: "ORDER_INSTRUMENT_NOT_TRADABLE" });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US order cross-market & order type guards", () => {
  it("rejects cross-market orders (VN on international, US on base/derivatives) and ATO/ATC on US with 422", async () => {
    const { userId, cookie } = await createUserCookie("xmarket");
    const { base, derivatives } = await ensurePersonalAccounts(db, { userId, now: new Date(IN_SESSION_MS) });
    const intlId = await openInternationalForUser(cookie);

    const vnOnIntl = await call("POST", `/accounts/${intlId}/orders`, {
      cookie,
      body: { clientOrderId: "xm-1", symbol: VN_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 45_000 },
    });
    expect(vnOnIntl.statusCode).toBe(HTTP.unprocessable);

    const usOnBase = await call("POST", `/accounts/${base.id}/orders`, {
      cookie,
      body: { clientOrderId: "xm-2", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(usOnBase.statusCode).toBe(HTTP.unprocessable);

    const usOnDeriv = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "xm-3", symbol: US_SYM, side: "buy", type: "LO", quantity: 1, limitPrice: AAPL_PRICE },
    });
    expect(usOnDeriv.statusCode).toBe(HTTP.unprocessable);

    const atoOnUs = await call("POST", `/accounts/${intlId}/orders`, {
      cookie,
      body: { clientOrderId: "xm-ato", symbol: US_SYM, side: "buy", type: "ATO", quantity: 1 },
    });
    expect(atoOnUs.statusCode).toBe(HTTP.unprocessable);

    const atcOnUs = await call("POST", `/accounts/${intlId}/orders`, {
      cookie,
      body: { clientOrderId: "xm-atc", symbol: US_SYM, side: "buy", type: "ATC", quantity: 1 },
    });
    expect(atcOnUs.statusCode).toBe(HTTP.unprocessable);
  });
});

describe("International account reset (BR-193)", () => {
  it("resets back to 100,000 USD, increments period_no, cancels pending US & FX orders, enforces 7-day cooldown", async () => {
    const { cookie } = await createUserCookie("reset-intl");
    const period1Id = await openInternationalForUser(cookie);

    const buy = await call("POST", `/accounts/${period1Id}/orders`, {
      cookie,
      body: { clientOrderId: "rst-us-1", symbol: US_SYM, side: "buy", type: "LO", quantity: TEN_SHARES, limitPrice: AAPL_PRICE },
    });
    expect(buy.statusCode).toBe(HTTP.created);
    const usOrderId = (buy.json() as { id: string }).id;
    const fxOrderId = await seedPendingFxOrder(period1Id);

    const reset1 = await call("POST", `/accounts/${period1Id}/reset`, { cookie });
    expect(reset1.statusCode).toBe(HTTP.created);
    const period2 = (reset1.json() as { account: { id: string; periodNo: number; initialCash: number } }).account;
    expect(period2).toMatchObject({ periodNo: 2, initialCash: INTERNATIONAL_INITIAL_CASH });

    const cancelledUs = await db.selectFrom("orders").select("status").where("id", "=", usOrderId).executeTakeFirstOrThrow();
    expect(cancelledUs.status).toBe("cancelled");
    const cancelledFx = await db.selectFrom("fx_orders").select("status").where("id", "=", fxOrderId).executeTakeFirstOrThrow();
    expect(cancelledFx.status).toBe("cancelled");

    expect(await reconcileAccount(db, period1Id)).toEqual([]);
    expect(await reconcileAccount(db, period2.id)).toEqual([]);

    const tooSoon = await call("POST", `/accounts/${period2.id}/reset`, { cookie });
    expect(tooSoon.statusCode).toBe(HTTP.tooMany);
    expect(tooSoon.json()).toMatchObject({ code: "ACCOUNT_RESET_TOO_SOON" });

    wallNowMs += SEVEN_DAYS_MS;
    const reset2 = await call("POST", `/accounts/${period2.id}/reset`, { cookie });
    expect(reset2.statusCode).toBe(HTTP.created);
    expect(reset2.json()).toMatchObject({ account: { periodNo: 3, initialCash: INTERNATIONAL_INITIAL_CASH } });
  });
});

describe("Freshness in quote, board, and watchlist responses for US symbols", () => {
  it("includes freshness for US symbols in quotes, US board groups, and watchlists, while omitting it on VN symbols", async () => {
    const { cookie } = await createUserCookie("fresh-1");

    const quoteResponse = await call("GET", `/quotes?symbols=${US_SYM},${US_DOTTED_SYM},${VN_SYM}`);
    expect(quoteResponse.statusCode).toBe(HTTP.ok);
    const quoteList = (quoteResponse.json() as { quotes: Array<{ sym: string; freshness?: unknown }> }).quotes;
    expect(quoteList.find((q) => q.sym === US_SYM)?.freshness).toEqual({ class: "realtime", asOf: FRESH_AS_OF });
    expect(quoteList.find((q) => q.sym === US_DOTTED_SYM)?.freshness).toEqual({ class: "delayed", asOf: FRESH_AS_OF });
    expect(quoteList.find((q) => q.sym === VN_SYM)?.freshness).toBeUndefined();

    const boardResponse = await call("GET", "/quotes?group=US_UNIVERSE");
    expect(boardResponse.statusCode).toBe(HTTP.ok);
    const boardQuotes = (boardResponse.json() as { quotes: Array<{ sym: string; freshness?: unknown }> }).quotes;
    expect(boardQuotes.find((q) => q.sym === US_SYM)?.freshness).toEqual({ class: "realtime", asOf: FRESH_AS_OF });
    expect(boardQuotes.find((q) => q.sym === US_DOTTED_SYM)?.freshness).toEqual({ class: "delayed", asOf: FRESH_AS_OF });

    const createWatchlist = await call("POST", "/watchlists", { cookie, body: { name: "US+VN", symbols: [US_SYM, VN_SYM] } });
    expect(createWatchlist.statusCode).toBe(HTTP.created);
    const watchlistId = (createWatchlist.json() as { id: string }).id;

    const getWatchlist = await call("GET", `/watchlists/${watchlistId}`, { cookie });
    expect(getWatchlist.statusCode).toBe(HTTP.ok);
    const items = (getWatchlist.json() as { items: Array<{ symbol: string; freshness?: unknown }> }).items;
    expect(items.find((item) => item.symbol === US_SYM)?.freshness).toEqual({ class: "realtime", asOf: FRESH_AS_OF });
    expect(items.find((item) => item.symbol === VN_SYM)?.freshness).toBeUndefined();

    const listWatchlists = await call("GET", "/watchlists", { cookie });
    expect(listWatchlists.statusCode).toBe(HTTP.ok);
    const listedItems = (
      listWatchlists.json() as { watchlists: Array<{ id: string; items: Array<{ symbol: string; freshness?: unknown }> }> }
    ).watchlists.find((wl) => wl.id === watchlistId)?.items;
    expect(listedItems?.find((item) => item.symbol === US_SYM)?.freshness).toEqual({ class: "realtime", asOf: FRESH_AS_OF });

    const wlQuotes = await call("GET", `/quotes?group=watchlist:${watchlistId}`, { cookie });
    expect(wlQuotes.statusCode).toBe(HTTP.ok);
    const wlQuoteItems = (wlQuotes.json() as { quotes: Array<{ sym: string; freshness?: unknown }> }).quotes;
    expect(wlQuoteItems.find((q) => q.sym === US_SYM)?.freshness).toEqual({ class: "realtime", asOf: FRESH_AS_OF });
    expect(wlQuoteItems.find((q) => q.sym === VN_SYM)?.freshness).toBeUndefined();
  });
});
