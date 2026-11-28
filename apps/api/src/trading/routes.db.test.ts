import { BASE_INITIAL_CASH, TRADE_ORDERS_CHANNEL } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  postJournal,
  reconcileAccount,
  settleAccount,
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
const DOMAIN = "api-trading.example";
const PREFIX = "S5";
const STOCK_SYM = `${PREFIX}A`;
const CW_SYM = `${PREFIX}CW`;
const IDX_SYM = `${PREFIX}IDX`;
const SUSPENDED_SYM = `${PREFIX}SUS`;
const ONE_DAY_MS = 86_400_000;
const NO_LIMITS_DAY_OFFSET = 3; // 2026-11-26: no reference_prices row and no ohlcv_1d close
const TRADE_DATE = "2026-11-23";
const T2_DATE = "2026-11-25";
const PLACED_MS = Date.parse("2026-11-23T03:05:30.000Z"); // 10:05:30 VN
const EXPECTED_HOLD_100 = 4_456_675;
const DEFAULT_QTY = 100;
const DEFAULT_LIMIT = 44_500;
const HTTP = { ok: 200, created: 201, forbidden: 403, notFound: 404, conflict: 409, unprocessable: 422 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

async function call(
  method: InjectOptions["method"],
  path: string,
  options: { readonly body?: object; readonly cookie?: string; readonly origin?: string | null } = {},
) {
  const headers: Record<string, string> = {};
  if (options.origin !== null) headers["origin"] = options.origin ?? APP_ORIGIN;
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers,
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUserCookie(name: string, verified = true): Promise<{ userId: string; cookie: string }> {
  const email = `${name}@${DOMAIN}`;
  const userId = await createVerifiedTestUser(db, email);
  if (!verified) {
    await db.updateTable("users").set({ email_verified_at: null }).where("id", "=", userId).execute();
  }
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

async function setPhase(phase: string): Promise<void> {
  await redis.hset("sys:state", "phase:HOSE", JSON.stringify({ phase, ts: clock.now().getTime() }));
}

async function getAccountId(cookie: string): Promise<string> {
  const res = await call("GET", "/accounts", { cookie });
  expect(res.statusCode).toBe(HTTP.ok);
  return (res.json() as { accounts: { id: string }[] }).accounts[0]!.id;
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: CW_SYM, exchange: "HOSE", kind: "cw" });
  await createTestInstrument(db, { symbol: IDX_SYM, exchange: "INDEX", kind: "index" });
  await createTestInstrument(db, { symbol: SUSPENDED_SYM, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: STOCK_SYM, trading_date: TRADE_DATE, ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" },
      { symbol: STOCK_SYM, trading_date: "2026-11-24", ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" },
      { symbol: STOCK_SYM, trading_date: T2_DATE, ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" },
      { symbol: SUSPENDED_SYM, trading_date: TRADE_DATE, ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" },
    ])
    .execute();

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
});

async function holdJournalCount(accountId: string): Promise<number> {
  const row = await db
    .selectFrom("ledger_journals")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("account_id", "=", accountId)
    .where("kind", "=", "order_hold")
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

beforeEach(async () => {
  clock = new FakeClock(new Date(PLACED_MS));
  await db.updateTable("instruments").set({ status: "listed" }).where("symbol", "=", SUSPENDED_SYM).execute();
  await deleteTestUsers(db, DOMAIN);
  await setPhase("CONT");
});

afterAll(async () => {
  await app.close();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("trading API accounts & orders", () => {
  it("GET /accounts creates the base account once with 1,000,000,000 VND (BR-30)", async () => {
    const { cookie } = await createUserCookie("acc");
    const first = await call("GET", "/accounts", { cookie });
    const second = await call("GET", "/accounts", { cookie });
    expect(first.statusCode).toBe(HTTP.ok);
    const accountId = (first.json() as { accounts: { id: string }[] }).accounts[0]!.id;
    expect(second.json()).toEqual(first.json());

    const detail = await call("GET", `/accounts/${accountId}`, { cookie });
    expect(detail.statusCode).toBe(HTTP.ok);
    expect(detail.json()).toMatchObject({
      id: accountId,
      kind: "base",
      status: "active",
      initialCash: BASE_INITIAL_CASH,
      cash: { available: BASE_INITIAL_CASH, held: 0 },
      positions: [],
    });
  });

  it("places a LO buy: 201, hold 4,456,675, eligibleFrom 10:06 VN", async () => {
    const { cookie } = await createUserCookie("place1");
    const accountId = await getAccountId(cookie);
    const response = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    expect(response.statusCode).toBe(HTTP.created);
    expect(response.json()).toMatchObject({
      status: "open",
      filledQuantity: 0,
      tradingDate: TRADE_DATE,
      eligibleFrom: "2026-11-23T03:06:00.000Z",
    });
    const detail = await call("GET", `/accounts/${accountId}`, { cookie });
    expect(detail.json().cash).toEqual({ available: 995_543_325, held: EXPECTED_HOLD_100 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("trading API idempotency", () => {

  it("same clientOrderId and identical body returns the first order with 200 and holds once (BR-39)", async () => {
    const { cookie } = await createUserCookie("idem1");
    const accountId = await getAccountId(cookie);
    const body = { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 };
    const first = await call("POST", `/accounts/${accountId}/orders`, { cookie, body });
    const second = await call("POST", `/accounts/${accountId}/orders`, { cookie, body });
    expect(first.statusCode).toBe(HTTP.created);
    expect(second.statusCode).toBe(HTTP.ok);
    expect(second.json().id).toBe(first.json().id);
    expect((await call("GET", `/accounts/${accountId}`, { cookie })).json().cash.held).toBe(EXPECTED_HOLD_100);
    expect(await holdJournalCount(accountId)).toBe(1);

    await setPhase("CLOSED");
    const afterClose = await call("POST", `/accounts/${accountId}/orders`, { cookie, body });
    expect(afterClose.statusCode).toBe(HTTP.ok);
    expect(afterClose.json().id).toBe(first.json().id);
  });

  it("same clientOrderId with a different body → 409 ORDER_IDEMPOTENCY_KEY_REUSED and writes nothing", async () => {
    const { cookie } = await createUserCookie("idem2");
    const accountId = await getAccountId(cookie);
    await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    for (const badBody of [
      { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 200, limitPrice: 44_500 },
      { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_550 },
      { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "MKT", quantity: 100 },
    ]) {
      const conflict = await call("POST", `/accounts/${accountId}/orders`, { cookie, body: badBody });
      expect(conflict.statusCode).toBe(HTTP.conflict);
      expect(conflict.json().code).toBe("ORDER_IDEMPOTENCY_KEY_REUSED");
    }
    const orders = await db.selectFrom("orders").select("id").where("account_id", "=", accountId).execute();
    expect(orders).toHaveLength(1);
    expect((await call("GET", `/accounts/${accountId}`, { cookie })).json().cash.held).toBe(EXPECTED_HOLD_100);
  });
});

describe("trading API idempotency before validation (review I2, Ruling 5)", () => {
  it("a repeat after the instrument was suspended returns 200 with the existing order", async () => {
    const { cookie } = await createUserCookie("idem3");
    const accountId = await getAccountId(cookie);
    const body = { clientOrderId: "c1", symbol: SUSPENDED_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 };
    const first = await call("POST", `/accounts/${accountId}/orders`, { cookie, body });
    expect(first.statusCode).toBe(HTTP.created);
    await db.updateTable("instruments").set({ status: "suspended" }).where("symbol", "=", SUSPENDED_SYM).execute();

    const repeat = await call("POST", `/accounts/${accountId}/orders`, { cookie, body });
    expect(repeat.statusCode).toBe(HTTP.ok);
    expect(repeat.json().id).toBe(first.json().id);
  });

  it("a repeat on a later trading date without price limits returns 200 with the existing order", async () => {
    const { cookie } = await createUserCookie("idem4");
    const accountId = await getAccountId(cookie);
    const body = { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 };
    const first = await call("POST", `/accounts/${accountId}/orders`, { cookie, body });
    expect(first.statusCode).toBe(HTTP.created);
    clock.advance(NO_LIMITS_DAY_OFFSET * ONE_DAY_MS);

    const repeat = await call("POST", `/accounts/${accountId}/orders`, { cookie, body });
    expect(repeat.statusCode).toBe(HTTP.ok);
    expect(repeat.json().id).toBe(first.json().id);
  });

  it("a reused key naming an unknown symbol is 409 ORDER_IDEMPOTENCY_KEY_REUSED, not 422", async () => {
    const { cookie } = await createUserCookie("idem5");
    const accountId = await getAccountId(cookie);
    await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    const reused = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "c1", symbol: `${PREFIX}NOPE`, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    expect(reused.statusCode).toBe(HTTP.conflict);
    expect(reused.json().code).toBe("ORDER_IDEMPOTENCY_KEY_REUSED");
  });
});

describe("trading API concurrency & validation", () => {

  it("symbol case does not change the fingerprint", async () => {
    const { cookie } = await createUserCookie("case");
    const accountId = await getAccountId(cookie);
    const first = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "c1", symbol: STOCK_SYM.toLowerCase(), side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    const second = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    expect(first.statusCode).toBe(HTTP.created);
    expect(second.statusCode).toBe(HTTP.ok);
  });

  it("placeOrder concurrent duplicates create one order", async () => {
    const { cookie } = await createUserCookie("conc1");
    const accountId = await getAccountId(cookie);
    const identical = { clientOrderId: "same", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 };
    const responses = await Promise.all(
      [identical, identical, identical, identical].map((body) => call("POST", `/accounts/${accountId}/orders`, { cookie, body })),
    );
    const statuses = responses.map((r) => r.statusCode).sort((a, b) => a - b);
    expect(statuses).toEqual([HTTP.ok, HTTP.ok, HTTP.ok, HTTP.created]);
    const winnerId = responses.find((r) => r.statusCode === HTTP.created)!.json().id as string;
    for (const response of responses) expect(response.json().id).toBe(winnerId);
    expect(await holdJournalCount(accountId)).toBe(1);
    expect((await call("GET", `/accounts/${accountId}`, { cookie })).json().cash.held).toBe(EXPECTED_HOLD_100);
  });

});

describe("trading API concurrent duplicates (review I6)", () => {
  it("concurrent duplicates with mixed bodies: the winner gets 201, same-body repeats 200, other bodies 409", async () => {
    const { cookie } = await createUserCookie("conc3");
    const accountId = await getAccountId(cookie);
    const bodyA = { clientOrderId: "same", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 };
    const bodyB = { clientOrderId: "same", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 200, limitPrice: 44_500 };
    const bodies = [bodyA, bodyA, bodyA, bodyB, bodyB];
    const responses = await Promise.all(
      bodies.map((body) => call("POST", `/accounts/${accountId}/orders`, { cookie, body })),
    );
    const winnerIndex = responses.findIndex((r) => r.statusCode === HTTP.created);
    expect(responses.filter((r) => r.statusCode === HTTP.created)).toHaveLength(1);
    const winnerBody = bodies[winnerIndex];
    const winnerId = responses[winnerIndex]!.json().id as string;
    responses.forEach((response, index) => {
      if (index === winnerIndex) return;
      if (bodies[index] === winnerBody) {
        expect(response.statusCode).toBe(HTTP.ok);
        expect(response.json().id).toBe(winnerId);
      } else {
        expect(response.statusCode).toBe(HTTP.conflict);
        expect(response.json().code).toBe("ORDER_IDEMPOTENCY_KEY_REUSED");
      }
    });
    const orders = await db.selectFrom("orders").select("id").where("account_id", "=", accountId).execute();
    expect(orders).toHaveLength(1);
    expect(await holdJournalCount(accountId)).toBe(1);
  });

});

describe("trading API concurrent buys", () => {
  it("concurrent buys cannot overspend", async () => {
    const { cookie } = await createUserCookie("conc2");
    const accountId = await getAccountId(cookie);
    await db.updateTable("cash_balances").set({ available: 5_000_000 }).where("account_id", "=", accountId).execute();
    const [r1, r2] = await Promise.all([
      call("POST", `/accounts/${accountId}/orders`, {
        cookie,
        body: { clientOrderId: "o1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
      }),
      call("POST", `/accounts/${accountId}/orders`, {
        cookie,
        body: { clientOrderId: "o2", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
      }),
    ]);
    const statuses = [r1!.statusCode, r2!.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([HTTP.created, HTTP.unprocessable]);
  });
});

describe("trading API rejection matrix", () => {

  it.each([
    ["CLOSED phase", { phase: "CLOSED" }, "ORDER_SESSION_CLOSED"],
    ["BREAK phase", { phase: "BREAK" }, "ORDER_SESSION_CLOSED"],
    ["ATC in CONT", { type: "ATC" }, "ORDER_TYPE_PHASE_MISMATCH"],
    ["off tick", { limitPrice: 44_520 }, "ORDER_PRICE_TICK_INVALID"],
    ["out of band", { limitPrice: 48_050 }, "ORDER_PRICE_OUT_OF_BAND"],
    ["odd lot", { quantity: 50 }, "ORDER_QUANTITY_LOT_INVALID"],
    ["sell without shares", { side: "sell" }, "ORDER_POSITION_INSUFFICIENT"],
    ["index symbol", { symbol: IDX_SYM }, "ORDER_INSTRUMENT_NOT_TRADABLE"],
  ])("rejects %s with 422 %s and writes nothing", async (_label, patch, expectedCode) => {
    if ("phase" in patch && patch.phase !== undefined) await setPhase(patch.phase);
    const { cookie } = await createUserCookie(`rej-${expectedCode}`);
    const accountId = await getAccountId(cookie);
    const type = "type" in patch && patch.type !== undefined ? patch.type : "LO";
    const body = {
      clientOrderId: "rej",
      symbol: "symbol" in patch && patch.symbol !== undefined ? patch.symbol : STOCK_SYM,
      side: "side" in patch && patch.side !== undefined ? patch.side : "buy",
      type,
      quantity: "quantity" in patch && patch.quantity !== undefined ? patch.quantity : DEFAULT_QTY,
      ...(type === "LO" ? { limitPrice: "limitPrice" in patch && patch.limitPrice !== undefined ? patch.limitPrice : DEFAULT_LIMIT } : {}),
    };
    const res = await call("POST", `/accounts/${accountId}/orders`, { cookie, body });
    expect(res.statusCode).toBe(HTTP.unprocessable);
    expect(res.json().code).toBe(expectedCode);
    const orders = await db.selectFrom("orders").select("id").where("account_id", "=", accountId).execute();
    expect(orders).toHaveLength(0);
  });
});

describe("trading API symbols, cancel, T+2 & auth", () => {

  it("unknown symbol → 422 UNKNOWN_SYMBOL and CW without ref → 422 ORDER_PRICE_LIMITS_UNAVAILABLE", async () => {
    const { cookie } = await createUserCookie("sym");
    const accountId = await getAccountId(cookie);
    const unknown = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "u1", symbol: "NOPE", side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    expect(unknown.statusCode).toBe(HTTP.unprocessable);
    expect(unknown.json().code).toBe("UNKNOWN_SYMBOL");

    const cw = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "cw1", symbol: CW_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 1_230 },
    });
    expect(cw.statusCode).toBe(HTTP.unprocessable);
    expect(cw.json().code).toBe("ORDER_PRICE_LIMITS_UNAVAILABLE");
  });

  it("cancel releases the hold and is idempotent; cancelling a filled order → 409", async () => {
    const { cookie } = await createUserCookie("cancel");
    const accountId = await getAccountId(cookie);
    const created = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    const orderId = created.json().id as string;
    const cancelled = await call("POST", `/accounts/${accountId}/orders/${orderId}/cancel`, { cookie });
    expect(cancelled.statusCode).toBe(HTTP.ok);
    expect(cancelled.json().status).toBe("cancelled");
    expect((await call("GET", `/accounts/${accountId}`, { cookie })).json().cash).toEqual({ available: BASE_INITIAL_CASH, held: 0 });
    expect((await call("POST", `/accounts/${accountId}/orders/${orderId}/cancel`, { cookie })).statusCode).toBe(HTTP.ok);

    await db.updateTable("orders").set({ filled_qty: 100, status: "filled" }).where("id", "=", orderId).execute();
    const filledCancel = await call("POST", `/accounts/${accountId}/orders/${orderId}/cancel`, { cookie });
    expect(filledCancel.statusCode).toBe(HTTP.conflict);
    expect(filledCancel.json().code).toBe("ORDER_STATUS_NOT_CANCELLABLE");
  });
});

describe("trading API cancel ownership (review m2)", () => {
  it("cancelling another account's order is 404 without touching that order's row lock", async () => {
    const owner = await createUserCookie("cancel-owner");
    const ownerAccountId = await getAccountId(owner.cookie);
    const created = await call("POST", `/accounts/${ownerAccountId}/orders`, {
      cookie: owner.cookie,
      body: { clientOrderId: "c1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500 },
    });
    const orderId = created.json().id as string;
    const intruder = await createUserCookie("cancel-intruder");
    const intruderAccountId = await getAccountId(intruder.cookie);

    let releaseRowLock: () => void = () => undefined;
    const rowLockReleased = new Promise<void>((resolve) => {
      releaseRowLock = resolve;
    });
    let rowLocked: () => void = () => undefined;
    const rowLockTaken = new Promise<void>((resolve) => {
      rowLocked = resolve;
    });
    const holder = db.transaction().execute(async (trx) => {
      await trx.selectFrom("orders").select("id").where("id", "=", orderId).forUpdate().execute();
      rowLocked();
      await rowLockReleased;
    });
    await rowLockTaken;
    try {
      const attempt = await call("POST", `/accounts/${intruderAccountId}/orders/${orderId}/cancel`, { cookie: intruder.cookie });
      expect(attempt.statusCode).toBe(HTTP.notFound);
    } finally {
      releaseRowLock();
      await holder;
    }
    const order = await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(order.status).toBe("open");
  });
});

describe("trading API T+2 & auth", () => {

  it("sell of settled shares is accepted; selling more than available or unsettled shares → 422 ORDER_POSITION_INSUFFICIENT (BR-46, Ruling 13)", async () => {
    const { userId, cookie } = await createUserCookie("t2");
    const account = await ensureBaseAccount(db, { userId, now: clock.now() });
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId: account.id,
        kind: "order_fill",
        refType: "order",
        refId: "00000000-0000-0000-0000-000000000099",
        tradingDate: TRADE_DATE,
        occurredAt: clock.now(),
        idempotencyKey: `t2-seed:${account.id}`,
        postings: [
          { accountId: account.id, bucket: "sec.pending", unit: STOCK_SYM, amount: 100, availableOn: T2_DATE },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: STOCK_SYM, amount: -100, availableOn: null },
        ],
      }),
    );

    clock = new FakeClock(new Date("2026-11-24T03:05:30.000Z"));
    await setPhase("CONT");
    const d1Sell = await call("POST", `/accounts/${account.id}/orders`, {
      cookie,
      body: { clientOrderId: "s1", symbol: STOCK_SYM, side: "sell", type: "LO", quantity: 100, limitPrice: 45_000 },
    });
    expect(d1Sell.statusCode).toBe(HTTP.unprocessable);
    expect(d1Sell.json().code).toBe("ORDER_POSITION_INSUFFICIENT");

    await settleAccount(db, { accountId: account.id, tradingDate: T2_DATE, now: clock.now() });
    clock = new FakeClock(new Date("2026-11-25T03:05:30.000Z"));
    await setPhase("CONT");
    const overSell = await call("POST", `/accounts/${account.id}/orders`, {
      cookie,
      body: { clientOrderId: "s2", symbol: STOCK_SYM, side: "sell", type: "LO", quantity: 200, limitPrice: 45_000 },
    });
    expect(overSell.statusCode).toBe(HTTP.unprocessable);
    expect(overSell.json().code).toBe("ORDER_POSITION_INSUFFICIENT");

    const okSell = await call("POST", `/accounts/${account.id}/orders`, {
      cookie,
      body: { clientOrderId: "s3", symbol: STOCK_SYM, side: "sell", type: "LO", quantity: 100, limitPrice: 45_000 },
    });
    expect(okSell.statusCode).toBe(HTTP.created);
    const pos = await db.selectFrom("positions").select(["qty_available", "qty_held"]).where("account_id", "=", account.id).executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_available: 0, qty_held: 100 });
  });
});

describe("trading API auth & publish", () => {

  it("ownership, auth, csrf and post-commit publishes work", async () => {
    const { userId, cookie } = await createUserCookie("pub");
    const { cookie: otherCookie } = await createUserCookie("other");
    const { cookie: unverifiedCookie } = await createUserCookie("unv", false);
    const accountId = await getAccountId(cookie);

    expect((await call("GET", `/accounts/${accountId}`, { cookie: otherCookie })).statusCode).toBe(HTTP.notFound);
    expect((await call("GET", "/accounts", { cookie: unverifiedCookie })).statusCode).toBe(HTTP.forbidden);
    expect((await call("POST", `/accounts/${accountId}/orders`, { cookie, origin: null, body: {} })).statusCode).toBe(HTTP.forbidden);

    const sub = new Redis(TEST_VALKEY_URL);
    const received: string[] = [];
    const expectedEventCount = 2;
    const waitMs = 100;
    await sub.subscribe(TRADE_ORDERS_CHANNEL, `user:${userId}`);
    sub.on("message", (_ch, message) => received.push(message));

    const res = await call("POST", `/accounts/${accountId}/orders`, {
      cookie,
      body: { clientOrderId: "p1", symbol: STOCK_SYM, side: "buy", type: "LO", quantity: DEFAULT_QTY, limitPrice: DEFAULT_LIMIT },
    });
    expect(res.statusCode).toBe(HTTP.created);
    await new Promise((r) => setTimeout(r, waitMs));
    await sub.quit();
    expect(received.length).toBeGreaterThanOrEqual(expectedEventCount);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
