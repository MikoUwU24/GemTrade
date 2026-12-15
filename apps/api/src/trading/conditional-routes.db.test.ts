import { CONDITIONAL_ORDERS_ACTIVE_MAX } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestFutureContract,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  insertConditionalOrders,
  openInternationalAccount,
  postJournal,
  seedTestFuturesPosition,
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
const DOMAIN = "api-cond.example";
const PREFIX = "ACO";
const SYMBOL = `${PREFIX}1`;
const FUT_SYMBOL = `${PREFIX}F1`;
const TRADE_DATE = "2030-03-04";
const LAST_TRADING = "2030-03-21";
const NOW_MS = Date.parse("2030-03-04T03:05:30.000Z"); // 10:05:30 VN
const QTY = 100;
const CONCURRENT_POSTS = 5;
const OCO_LEGS = 2;
const FREE_SLOTS = 2;
const PRE_EXISTING_ACTIVE = CONDITIONAL_ORDERS_ACTIVE_MAX - FREE_SLOTS;
const HTTP = { ok: 200, created: 201, notFound: 404, conflict: 409, unprocessable: 422 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

async function call(method: InjectOptions["method"], path: string, options: { body?: object; cookie: string }) {
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers: { origin: APP_ORIGIN, cookie: options.cookie },
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function signedInHolder(name: string, shares: number) {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${String(Date.now())}`;
  await db
    .insertInto("sessions")
    .values({ user_id: userId, token_hash: hashToken(token), last_seen_at: clock.now(), created_at: clock.now(), ip: "10.0.0.1" })
    .execute();
  const { base, derivatives } = await ensurePersonalAccounts(db, { userId, now: clock.now() });
  if (shares > 0) {
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId: base.id,
        kind: "account_open",
        refType: "account",
        refId: base.id,
        tradingDate: TRADE_DATE,
        occurredAt: clock.now(),
        idempotencyKey: `cond-api-seed:${base.id}`,
        postings: [
          { accountId: base.id, bucket: "sec.available", unit: SYMBOL, amount: shares, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -shares, availableOn: null },
        ],
      }),
    );
  }
  return { userId, cookie: `gt_session=${token}`, baseId: base.id, derivativesId: derivatives.id };
}

async function signedInDerivatives(name: string) {
  const holder = await signedInHolder(name, 0);
  return { cookie: holder.cookie, derivativesId: holder.derivativesId };
}

function stopLossBody(clientRequestId: string, overrides: object = {}) {
  return {
    clientRequestId,
    symbol: SYMBOL.toLowerCase(),
    quantity: QTY,
    stopLoss: { triggerPrice: 44_000, orderType: "LO", limitPrice: 43_900 },
    ...overrides,
  };
}

async function activeCount(accountId: string): Promise<number> {
  const row = await db
    .selectFrom("conditional_orders")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("account_id", "=", accountId)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await createTestFutureContract(db, { symbol: FUT_SYMBOL, lastTradingDate: LAST_TRADING });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: SYMBOL, trading_date: TRADE_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "test" },
      { symbol: FUT_SYMBOL, trading_date: TRADE_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "test" },
    ])
    .execute();
  clock = new FakeClock(new Date(NOW_MS));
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

beforeEach(async () => {
  await redis.flushdb();
  await redis.hset("sys:state", "phase:HOSE", JSON.stringify({ phase: "CONT", ts: NOW_MS }));
  await redis.hset("sys:state", "phase:DERIVATIVES", JSON.stringify({ phase: "CONT", ts: NOW_MS }));
});

afterAll(async () => {
  await app.close();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("POST /accounts/:id/conditional-orders", () => {
  it("creates a standalone stop-loss (201) expiring on the 30th session and lists it", async () => {
    const user = await signedInHolder("c1", QTY);
    const res = await call("POST", `/accounts/${user.baseId}/conditional-orders`, { cookie: user.cookie, body: stopLossBody("sl-1") });

    expect(res.statusCode).toBe(HTTP.created);
    const [created] = (res.json() as { conditionalOrders: { id: string; symbol: string; status: string; expiresOn: string; ocoGroupId: string | null }[] }).conditionalOrders;
    expect(created).toMatchObject({ symbol: SYMBOL, side: "sell", status: "active", ocoGroupId: null, expiresOn: "2030-04-15" });
    const list = await call("GET", `/accounts/${user.baseId}/conditional-orders?status=active`, { cookie: user.cookie });
    expect((list.json() as { conditionalOrders: { id: string }[] }).conditionalOrders.map((row) => row.id)).toEqual([created!.id]);
  });

  it("creates an OCO pair sharing one oco_group_id", async () => {
    const user = await signedInHolder("c2", QTY);
    const res = await call("POST", `/accounts/${user.baseId}/conditional-orders`, {
      cookie: user.cookie,
      body: stopLossBody("oco-1", { takeProfit: { triggerPrice: 50_000, orderType: "MKT" } }),
    });

    expect(res.statusCode).toBe(HTTP.created);
    const rows = (res.json() as { conditionalOrders: { kind: string; ocoGroupId: string | null }[] }).conditionalOrders;
    expect(rows.map((row) => row.kind)).toEqual(["stop_loss", "take_profit"]);
    expect(rows[0]!.ocoGroupId).not.toBeNull();
    expect(rows[0]!.ocoGroupId).toBe(rows[1]!.ocoGroupId);
  });

  it.each([
    { name: "international account → CONDITIONAL_ACCOUNT_KIND", code: "CONDITIONAL_ACCOUNT_KIND", international: true, body: {} },
    { name: "position too small → CONDITIONAL_POSITION_INSUFFICIENT", code: "CONDITIONAL_POSITION_INSUFFICIENT", international: false, body: { quantity: QTY + QTY } },
    { name: "trigger 44.010 off the tick → CONDITIONAL_TICK_SIZE", code: "CONDITIONAL_TICK_SIZE", international: false, body: { stopLoss: { triggerPrice: 44_010, orderType: "MKT" } } },
    { name: "odd lot 1.050 → ORDER_QUANTITY_LOT_INVALID", code: "ORDER_QUANTITY_LOT_INVALID", international: false, body: { quantity: 1_050 } },
    { name: "OCO stop ≥ take-profit → CONDITIONAL_OCO_ORDER", code: "CONDITIONAL_OCO_ORDER", international: false, body: { takeProfit: { triggerPrice: 43_000, orderType: "MKT" } } },
  ])("rejects with 422 when $name", async ({ code, international, body }) => {
    const user = await signedInHolder(`r-${code.toLowerCase()}`, QTY);
    const accountId = international
      ? (await openInternationalAccount(db, { userId: user.userId, initialCash: 100_000, now: clock.now() })).id
      : user.baseId;
    const res = await call("POST", `/accounts/${accountId}/conditional-orders`, { cookie: user.cookie, body: stopLossBody("r-1", body) });

    expect(res.statusCode).toBe(HTTP.unprocessable);
    expect(res.json()).toMatchObject({ code });
    expect(await activeCount(accountId)).toBe(0);
  });
});

describe("POST /accounts/:id/conditional-orders: idempotency and the 50 cap", () => {
  it("replays the same clientRequestId with 200 and the same ids, and refuses a different body with 409", async () => {
    const user = await signedInHolder("c3", QTY);
    const first = await call("POST", `/accounts/${user.baseId}/conditional-orders`, { cookie: user.cookie, body: stopLossBody("same-1") });
    const replay = await call("POST", `/accounts/${user.baseId}/conditional-orders`, { cookie: user.cookie, body: stopLossBody("same-1") });
    const reused = await call("POST", `/accounts/${user.baseId}/conditional-orders`, {
      cookie: user.cookie,
      body: stopLossBody("same-1", { stopLoss: { triggerPrice: 43_500, orderType: "MKT" } }),
    });

    expect([first.statusCode, replay.statusCode, reused.statusCode]).toEqual([HTTP.created, HTTP.ok, HTTP.conflict]);
    expect(replay.json()).toEqual(first.json());
    expect(reused.json()).toMatchObject({ code: "ORDER_IDEMPOTENCY_KEY_REUSED" });
  });

  it("holds the 50-active cap under 5 concurrent POSTs when 48 are active (RF6)", async () => {
    const user = await signedInHolder("cap", QTY);
    await db.transaction().execute((trx) =>
      insertConditionalOrders(
        trx,
        Array.from({ length: PRE_EXISTING_ACTIVE }, (_unused, index) => ({
          account_id: user.baseId,
          client_request_id: `pre-${String(index)}`,
          symbol: SYMBOL,
          kind: "stop_loss",
          trigger_price: 44_000,
          order_type: "MKT",
          qty: QTY,
          created_at: clock.now(),
          eligible_from: clock.now(),
          expires_on: "2030-04-15",
        })),
      ),
    );

    const responses = await Promise.all(
      Array.from({ length: CONCURRENT_POSTS }, (_unused, index) =>
        call("POST", `/accounts/${user.baseId}/conditional-orders`, { cookie: user.cookie, body: stopLossBody(`race-${String(index)}`) }),
      ),
    );

    const statuses = responses.map((res) => res.statusCode);
    expect(statuses.filter((status) => status === HTTP.created)).toHaveLength(FREE_SLOTS);
    expect(statuses.filter((status) => status === HTTP.unprocessable)).toHaveLength(CONCURRENT_POSTS - FREE_SLOTS);
    expect(responses.filter((res) => res.statusCode === HTTP.unprocessable).map((res) => (res.json() as { code: string }).code)).toEqual(
      Array.from({ length: CONCURRENT_POSTS - FREE_SLOTS }, () => "CONDITIONAL_LIMIT_REACHED"),
    );
    expect(await activeCount(user.baseId)).toBe(CONDITIONAL_ORDERS_ACTIVE_MAX);
  });
});

describe("DELETE /accounts/:id/conditional-orders/:id", () => {
  it("cancels an active OCO leg and its sibling (200), then answers 409 CONDITIONAL_NOT_ACTIVE", async () => {
    const user = await signedInHolder("d1", QTY);
    const created = await call("POST", `/accounts/${user.baseId}/conditional-orders`, {
      cookie: user.cookie,
      body: stopLossBody("del-1", { takeProfit: { triggerPrice: 50_000, orderType: "MKT" } }),
    });
    const [stop] = (created.json() as { conditionalOrders: { id: string }[] }).conditionalOrders;

    const first = await call("DELETE", `/accounts/${user.baseId}/conditional-orders/${stop!.id}`, { cookie: user.cookie });
    const second = await call("DELETE", `/accounts/${user.baseId}/conditional-orders/${stop!.id}`, { cookie: user.cookie });

    expect(first.statusCode).toBe(HTTP.ok);
    expect(first.json()).toMatchObject({ status: "cancelled", cancelReason: "user" });
    expect(await activeCount(user.baseId)).toBe(0);
    expect(second.statusCode).toBe(HTTP.conflict);
    expect(second.json()).toMatchObject({ code: "CONDITIONAL_NOT_ACTIVE" });
  });

  it("answers 404 for another user's account", async () => {
    const owner = await signedInHolder("d2", QTY);
    const stranger = await signedInHolder("d3", 0);
    const res = await call("DELETE", `/accounts/${owner.baseId}/conditional-orders/00000000-0000-4000-8000-000000000000`, {
      cookie: stranger.cookie,
    });
    expect(res.statusCode).toBe(HTTP.notFound);
  });
});

function buyWithExits(clientOrderId: string, exits: object) {
  return { clientOrderId, symbol: SYMBOL, side: "buy", type: "LO", quantity: QTY, limitPrice: 44_500, exits };
}

describe("POST /accounts/:id/orders with exits (R3)", () => {
  it("creates the parent buy and two OCO children with parent_order_id, and a replay returns the same exit ids", async () => {
    const user = await signedInHolder("e1", 0);
    const firstBody = buyWithExits("buy-exits-1", {
      stopLoss: { triggerPrice: 42_000, orderType: "MKT" },
      takeProfit: { triggerPrice: 47_000, orderType: "LO", limitPrice: 47_000 },
    });
    const res = await call("POST", `/accounts/${user.baseId}/orders`, { cookie: user.cookie, body: firstBody });

    expect(res.statusCode).toBe(HTTP.created);
    const order = res.json() as { id: string; exitConditionalOrderIds: string[] };
    expect(order.exitConditionalOrderIds).toHaveLength(OCO_LEGS);
    const children = await db
      .selectFrom("conditional_orders")
      .select(["parent_order_id", "qty", "oco_group_id"])
      .where("account_id", "=", user.baseId)
      .execute();
    expect(children).toHaveLength(OCO_LEGS);
    expect(children.every((child) => child.parent_order_id === order.id && child.qty === QTY)).toBe(true);
    expect(children[0]!.oco_group_id).toBe(children[1]!.oco_group_id);
    const replay = await call("POST", `/accounts/${user.baseId}/orders`, { cookie: user.cookie, body: firstBody });
    expect(replay.statusCode).toBe(HTTP.ok);
    expect((replay.json() as { exitConditionalOrderIds: string[] }).exitConditionalOrderIds.toSorted()).toEqual(
      order.exitConditionalOrderIds.toSorted(),
    );
  });

  it("rolls back the parent when a child is invalid (off-tick trigger): 422 and no order", async () => {
    const user = await signedInHolder("e2", 0);
    const res = await call("POST", `/accounts/${user.baseId}/orders`, {
      cookie: user.cookie,
      body: buyWithExits("buy-exits-2", { stopLoss: { triggerPrice: 42_010, orderType: "MKT" } }),
    });

    expect(res.statusCode).toBe(HTTP.unprocessable);
    expect(res.json()).toMatchObject({ code: "CONDITIONAL_TICK_SIZE" });
    const orders = await db.selectFrom("orders").select("id").where("account_id", "=", user.baseId).execute();
    expect(orders).toHaveLength(0);
  });

  it("refuses exits on a sell order with CONDITIONAL_ACCOUNT_KIND", async () => {
    const user = await signedInHolder("e3", QTY);
    const res = await call("POST", `/accounts/${user.baseId}/orders`, {
      cookie: user.cookie,
      body: { ...buyWithExits("sell-exits-1", { stopLoss: { triggerPrice: 42_000, orderType: "MKT" } }), side: "sell" },
    });

    expect(res.statusCode).toBe(HTTP.unprocessable);
    expect(res.json()).toMatchObject({ code: "CONDITIONAL_ACCOUNT_KIND" });
  });
});

describe("POST /accounts/:id/orders exits replay (R3)", () => {
  it("a replay of the same clientOrderId with different exits answers 409 ORDER_IDEMPOTENCY_KEY_REUSED", async () => {
    const user = await signedInHolder("e4", 0);
    const plain = { clientOrderId: "buy-exits-4", symbol: SYMBOL, side: "buy", type: "LO", quantity: QTY, limitPrice: 44_500 };
    const first = await call("POST", `/accounts/${user.baseId}/orders`, { cookie: user.cookie, body: plain });
    const withStop = await call("POST", `/accounts/${user.baseId}/orders`, {
      cookie: user.cookie,
      body: buyWithExits("buy-exits-4", { stopLoss: { triggerPrice: 42_000, orderType: "MKT" } }),
    });
    const second = await call("POST", `/accounts/${user.baseId}/orders`, {
      cookie: user.cookie,
      body: buyWithExits("buy-exits-5", { stopLoss: { triggerPrice: 42_000, orderType: "MKT" } }),
    });
    const otherStop = await call("POST", `/accounts/${user.baseId}/orders`, {
      cookie: user.cookie,
      body: buyWithExits("buy-exits-5", { stopLoss: { triggerPrice: 41_000, orderType: "MKT" } }),
    });

    expect(first.statusCode).toBe(HTTP.created);
    expect(withStop.statusCode).toBe(HTTP.conflict);
    expect(withStop.json()).toMatchObject({ code: "ORDER_IDEMPOTENCY_KEY_REUSED" });
    expect(second.statusCode).toBe(HTTP.created);
    expect(otherStop.statusCode).toBe(HTTP.conflict);
    expect(otherStop.json()).toMatchObject({ code: "ORDER_IDEMPOTENCY_KEY_REUSED" });
    expect(await activeCount(user.baseId)).toBe(1);
  });

  it("rejects creating a conditional order for a US stock with 422 INSTRUMENT_MARKET_UNSUPPORTED", async () => {
    const user = await signedInHolder("us-cond", 0);
    await db
      .insertInto("instruments")
      .values({ symbol: "S15COND.US", exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
      .onConflict((oc) => oc.column("symbol").doNothing())
      .execute();
    try {
      const res = await call("POST", `/accounts/${user.baseId}/conditional-orders`, {
        cookie: user.cookie,
        body: stopLossBody("sl-us-1", { symbol: "S15COND.US" }),
      });
      expect(res.statusCode).toBe(HTTP.unprocessable);
      expect(res.json()).toMatchObject({ code: "INSTRUMENT_MARKET_UNSUPPORTED" });
    } finally {
      await db.deleteFrom("conditional_orders").where("symbol", "=", "S15COND.US").execute();
      await db.deleteFrom("instruments").where("symbol", "=", "S15COND.US").execute();
    }
  });
});

async function postFutConditional(
  owner: { readonly cookie: string; readonly derivativesId: string },
  body: object,
) {
  return call("POST", `/accounts/${owner.derivativesId}/conditional-orders`, { cookie: owner.cookie, body });
}

describe("POST conditional orders on a derivatives account (FR1, FR3)", () => {
  it("a short of 2 gets a buy stop-loss expiring on the contract's last trading date (FRF4)", async () => {
    const owner = await signedInDerivatives("fut-short");
    await seedTestFuturesPosition(db, {
      accountId: owner.derivativesId, symbol: FUT_SYMBOL, side: "sell", quantity: 2, price: 13_000, tradingDate: TRADE_DATE, occurredAt: new Date(NOW_MS),
    });
    const response = await postFutConditional(owner, {
      clientRequestId: "fut-sl-1", symbol: FUT_SYMBOL, quantity: 2, stopLoss: { triggerPrice: 13_200, orderType: "MKT" },
    });
    expect(response.statusCode).toBe(HTTP.created);
    expect((response.json() as { conditionalOrders: unknown[] }).conditionalOrders).toEqual([
      expect.objectContaining({ side: "buy", kind: "stop_loss", quantity: 2, symbol: FUT_SYMBOL, expiresOn: LAST_TRADING }),
    ]);
  });

  it("refuses a buy-side OCO whose stop is below its take-profit (CONDITIONAL_OCO_ORDER)", async () => {
    const owner = await signedInDerivatives("fut-oco");
    await seedTestFuturesPosition(db, {
      accountId: owner.derivativesId, symbol: FUT_SYMBOL, side: "sell", quantity: 1, price: 13_000, tradingDate: TRADE_DATE, occurredAt: new Date(NOW_MS),
    });
    const response = await postFutConditional(owner, {
      clientRequestId: "fut-oco-1", symbol: FUT_SYMBOL, quantity: 1, stopLoss: { triggerPrice: 12_800, orderType: "MKT" }, takeProfit: { triggerPrice: 13_200, orderType: "MKT" },
    });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "CONDITIONAL_OCO_ORDER" });
  });
});

describe("POST conditional orders on derivatives: position & instrument guards (FR1)", () => {
  it("refuses a flat account and a quantity above the position (CONDITIONAL_POSITION_INSUFFICIENT)", async () => {
    const owner = await signedInDerivatives("fut-flat");
    const flat = await postFutConditional(owner, {
      clientRequestId: "fut-flat-1", symbol: FUT_SYMBOL, quantity: 1, stopLoss: { triggerPrice: 12_800, orderType: "MKT" },
    });
    expect(flat.statusCode).toBe(HTTP.unprocessable);
    expect(flat.json()).toMatchObject({ code: "CONDITIONAL_POSITION_INSUFFICIENT" });
    await seedTestFuturesPosition(db, {
      accountId: owner.derivativesId, symbol: FUT_SYMBOL, side: "buy", quantity: 1, price: 13_000, tradingDate: TRADE_DATE, occurredAt: new Date(NOW_MS),
    });
    const tooMany = await postFutConditional(owner, {
      clientRequestId: "fut-many-1", symbol: FUT_SYMBOL, quantity: 2, stopLoss: { triggerPrice: 12_800, orderType: "MKT" },
    });
    expect(tooMany.statusCode).toBe(HTTP.unprocessable);
    expect(tooMany.json()).toMatchObject({ code: "CONDITIONAL_POSITION_INSUFFICIENT" });
  });

  it("refuses a stock symbol on a derivatives account (ORDER_INSTRUMENT_NOT_TRADABLE)", async () => {
    const owner = await signedInDerivatives("fut-stock");
    const response = await postFutConditional(owner, {
      clientRequestId: "fut-stock-1", symbol: SYMBOL, quantity: 100, stopLoss: { triggerPrice: 44_000, orderType: "MKT" },
    });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_INSTRUMENT_NOT_TRADABLE" });
  });
});

async function postFutOrderWithExits(
  owner: { readonly cookie: string; readonly derivativesId: string },
  input: { readonly clientOrderId: string; readonly side: "buy" | "sell"; readonly exits: object },
) {
  return call("POST", `/accounts/${owner.derivativesId}/orders`, {
    cookie: owner.cookie,
    body: {
      clientOrderId: input.clientOrderId,
      symbol: FUT_SYMBOL,
      side: input.side,
      type: "LO",
      quantity: 1,
      limitPrice: 13_000,
      exits: input.exits,
    },
  });
}

describe("POST /accounts/:id/orders with exits on a futures order (FR1)", () => {
  it("a futures SELL with exits creates buy-side children expiring on the contract's last trading date", async () => {
    const owner = await signedInDerivatives("fut-exit-sell");
    const response = await postFutOrderWithExits(owner, {
      clientOrderId: "fut-exit-sell-1",
      side: "sell",
      exits: { stopLoss: { triggerPrice: 13_200, orderType: "MKT" }, takeProfit: { triggerPrice: 12_800, orderType: "MKT" } },
    });
    expect(response.statusCode).toBe(HTTP.created);
    const order = response.json() as { id: string };
    const rows = await db.selectFrom("conditional_orders").select(["side", "kind", "expires_on", "parent_order_id"])
      .where("client_request_id", "=", "fut-exit-sell-1").orderBy("kind").execute();
    expect(rows.map((row) => [row.kind, row.side, row.expires_on])).toEqual([
      ["stop_loss", "buy", LAST_TRADING],
      ["take_profit", "buy", LAST_TRADING],
    ]);
    expect(rows.every((row) => row.parent_order_id === order.id)).toBe(true);
  });

  it("a futures BUY with exits creates sell-side children expiring on the contract's last trading date", async () => {
    const owner = await signedInDerivatives("fut-exit-buy");
    const response = await postFutOrderWithExits(owner, {
      clientOrderId: "fut-exit-buy-1",
      side: "buy",
      exits: { stopLoss: { triggerPrice: 12_800, orderType: "MKT" }, takeProfit: { triggerPrice: 13_200, orderType: "MKT" } },
    });
    expect(response.statusCode).toBe(HTTP.created);
    const order = response.json() as { id: string };
    const rows = await db.selectFrom("conditional_orders").select(["side", "kind", "expires_on", "parent_order_id"])
      .where("client_request_id", "=", "fut-exit-buy-1").orderBy("kind").execute();
    expect(rows.map((row) => [row.kind, row.side, row.expires_on])).toEqual([
      ["stop_loss", "sell", LAST_TRADING],
      ["take_profit", "sell", LAST_TRADING],
    ]);
    expect(rows.every((row) => row.parent_order_id === order.id)).toBe(true);
  });
});
