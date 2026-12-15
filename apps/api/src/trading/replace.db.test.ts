import { randomUUID } from "node:crypto";

import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestFutureContract,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  seedTestFuturesPosition,
} from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "replace-s13.example";
const SYMBOL = "REP1";
const FUT_SYMBOL = "REPF1";
const PREFIX = "REP";
const DATE = "2030-03-04";
const FUT_LAST_TRADING_DATE = "2030-03-21";
const NOW = new Date("2030-03-04T03:05:30.000Z");
const QTY = 100;
const LARGE_QTY = 22_000;
const FUT_MARGIN_QTY = 22;
const ORIGINAL_PRICE = 45_000;
const LOWER_PRICE = 44_900;
const HIGH_PRICE = 48_000;
const BAD_TICK_PRICE = 44_910;
const FUT_REF_PRICE = 13_000;
const FUT_CEIL_PRICE = 13_910;
const FUT_FLOOR_PRICE = 12_090;
const FUT_LOWER_PRICE = 12_950;
const FUT_OVER_MARGIN_PRICE = 13_500;
const FUT_STOP_PRICE = 13_200;
const FUT_STOP_MOVED_PRICE = 13_300;
const FUT_TAKE_PRICE = 12_800;
const FUT_CROSSED_STOP_PRICE = 12_700;
const INTL_TEST_PRICE = 10_000;
const PARTIAL_QTY = 50;
const ORIGINAL_TRIGGER = 44_000;
const TWO_ORDERS = 2;
const EXIT_STOP = 42_000;
const EXIT_TAKE = 47_000;
const HTTP = { ok: 200, created: 201, notFound: 404, conflict: 409, unprocessable: 422 } as const;
const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

async function user(name: string) {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${String(Date.now())}`;
  await db.insertInto("sessions").values({ user_id: userId, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" }).execute();
  const accounts = await ensurePersonalAccounts(db, { userId, now: NOW });
  return { ...accounts, userId, cookie: `gt_session=${token}` };
}

function call(path: string, cookie: string, body?: object) {
  return app.inject({
    method: "POST",
    url: `${API_PREFIX}${path}`,
    headers: { cookie, origin: APP_ORIGIN },
    ...(body === undefined ? {} : { payload: body }),
  });
}

async function placeFutures(accountId: string, cookie: string, input: { readonly clientOrderId: string; readonly quantity: number; readonly limitPrice: number }) {
  const response = await call(`/accounts/${accountId}/orders`, cookie, {
    clientOrderId: input.clientOrderId, symbol: FUT_SYMBOL, side: "buy", type: "LO", quantity: input.quantity, limitPrice: input.limitPrice,
  });
  expect(response.statusCode).toBe(HTTP.created);
  return (response.json() as { id: string }).id;
}

async function place(accountId: string, cookie: string, input: { readonly clientOrderId: string; readonly quantity?: number }) {
  const response = await call(`/accounts/${accountId}/orders`, cookie, { clientOrderId: input.clientOrderId, symbol: SYMBOL, side: "buy", type: "LO", quantity: input.quantity ?? QTY, limitPrice: ORIGINAL_PRICE });
  expect(response.statusCode).toBe(HTTP.created);
  return (response.json() as { id: string }).id;
}

async function replace(accountId: string, orderId: string, input: { readonly cookie: string; readonly limitPrice: number; readonly clientOrderId: string }) {
  return call(`/accounts/${accountId}/orders/${orderId}/replace`, input.cookie, { limitPrice: input.limitPrice, clientOrderId: input.clientOrderId });
}

async function orderState(orderId: string) {
  return db.selectFrom("orders").select(["status", "filled_qty", "held_cash_remaining", "limit_price"])
    .where("id", "=", orderId).executeTakeFirstOrThrow();
}

async function balance(accountId: string) {
  return db.selectFrom("cash_balances").select(["available", "held"]).where("account_id", "=", accountId).executeTakeFirstOrThrow();
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await createTestFutureContract(db, { symbol: FUT_SYMBOL, lastTradingDate: FUT_LAST_TRADING_DATE });
  await db.insertInto("reference_prices").values([
    { symbol: SYMBOL, trading_date: DATE, ref: ORIGINAL_PRICE, ceil: 48_150, floor: 41_850, source: "test" },
    { symbol: FUT_SYMBOL, trading_date: DATE, ref: FUT_REF_PRICE, ceil: FUT_CEIL_PRICE, floor: FUT_FLOOR_PRICE, source: "test" },
  ]).execute();
  const clock = new FakeClock(NOW);
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => clock.now(), marketClock: () => clock.now(), appOrigin: APP_ORIGIN });
  await app.ready();
});

beforeEach(async () => {
  await redis.flushdb();
  await redis.hset(
    "sys:state",
    "phase:HOSE",
    JSON.stringify({ phase: "CONT", ts: NOW.getTime() }),
    "phase:DERIVATIVES",
    JSON.stringify({ phase: "CONT", ts: NOW.getTime() }),
  );
});

afterAll(async () => {
  await app.close();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("POST order replace", () => {
  it("atomically cancels an open LO and holds only the new order", async () => {
    const owner = await user("happy");
    const oldId = await place(owner.base.id, owner.cookie, { clientOrderId: "happy-old" });
    const response = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: LOWER_PRICE, clientOrderId: "happy-new" });
    expect(response.statusCode).toBe(HTTP.created);
    const newId = (response.json() as { id: string }).id;
    expect(await orderState(oldId)).toMatchObject({ status: "cancelled", held_cash_remaining: 0 });
    expect(await orderState(newId)).toMatchObject({ status: "open", limit_price: LOWER_PRICE });
    expect((await balance(owner.base.id)).held).toBe((await orderState(newId)).held_cash_remaining);
  });

  it("RF3a: insufficient cash leaves the old order and hold unchanged", async () => {
    const owner = await user("cash");
    const oldId = await place(owner.base.id, owner.cookie, { clientOrderId: "cash-old", quantity: LARGE_QTY });
    const before = await balance(owner.base.id);
    const response = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: HIGH_PRICE, clientOrderId: "cash-new" });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_CASH_INSUFFICIENT" });
    expect(await orderState(oldId)).toMatchObject({ status: "open", held_cash_remaining: before.held });
    expect(await balance(owner.base.id)).toEqual(before);
    expect(await db.selectFrom("orders").select("id").where("account_id", "=", owner.base.id).execute()).toHaveLength(1);
  });

  it("RF3b: off-tick price leaves the old order and hold unchanged", async () => {
    const owner = await user("tick");
    const oldId = await place(owner.base.id, owner.cookie, { clientOrderId: "tick-old" });
    const before = await balance(owner.base.id);
    const response = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: BAD_TICK_PRICE, clientOrderId: "tick-new" });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_PRICE_TICK_INVALID" });
    expect(await orderState(oldId)).toMatchObject({ status: "open", held_cash_remaining: before.held });
    expect(await balance(owner.base.id)).toEqual(before);
  });

  it("RF4: partially filled order cannot be replaced", async () => {
    const owner = await user("partial");
    const oldId = await place(owner.base.id, owner.cookie, { clientOrderId: "partial-old" });
    await db.updateTable("orders").set({ status: "partially_filled", filled_qty: PARTIAL_QTY }).where("id", "=", oldId).execute();
    const before = await balance(owner.base.id);
    const response = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: LOWER_PRICE, clientOrderId: "partial-new" });
    expect(response.statusCode).toBe(HTTP.conflict);
    expect(response.json()).toMatchObject({ code: "ORDER_NOT_REPLACEABLE" });
    expect(await orderState(oldId)).toMatchObject({ status: "partially_filled", filled_qty: PARTIAL_QTY });
    expect(await balance(owner.base.id)).toEqual(before);
  });
});

describe("POST order replace with attached exits", () => {
  it("keeps attached exits active and moves them to the replacement order", async () => {
    const owner = await user("exits");
    const placed = await call(`/accounts/${owner.base.id}/orders`, owner.cookie, {
      clientOrderId: "exits-old", symbol: SYMBOL, side: "buy", type: "LO", quantity: QTY, limitPrice: ORIGINAL_PRICE,
      exits: { stopLoss: { triggerPrice: EXIT_STOP, orderType: "MKT" }, takeProfit: { triggerPrice: EXIT_TAKE, orderType: "LO", limitPrice: EXIT_TAKE } },
    });
    expect(placed.statusCode).toBe(HTTP.created);
    const oldId = (placed.json() as { id: string }).id;
    const response = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: LOWER_PRICE, clientOrderId: "exits-new" });
    expect(response.statusCode).toBe(HTTP.created);
    const newId = (response.json() as { id: string }).id;
    const exits = await db.selectFrom("conditional_orders").select(["status", "parent_order_id"])
      .where("account_id", "=", owner.base.id).execute();
    expect(exits).toHaveLength(TWO_ORDERS);
    expect(exits.every((exit) => exit.status === "active" && exit.parent_order_id === newId)).toBe(true);
  });
});

describe("POST order replace replay and access", () => {
  it("RF4: an open row with filled quantity is still not replaceable", async () => {
    const owner = await user("filled-open");
    const oldId = await place(owner.base.id, owner.cookie, { clientOrderId: "filled-open-old" });
    await db.updateTable("orders").set({ filled_qty: PARTIAL_QTY }).where("id", "=", oldId).execute();
    const before = await balance(owner.base.id);
    const response = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: LOWER_PRICE, clientOrderId: "filled-open-new" });
    expect(response.statusCode).toBe(HTTP.conflict);
    expect(response.json()).toMatchObject({ code: "ORDER_NOT_REPLACEABLE" });
    expect(await orderState(oldId)).toMatchObject({ status: "open", filled_qty: PARTIAL_QTY });
    expect(await balance(owner.base.id)).toEqual(before);
  });

  it("retries the same clientOrderId with 200 and only one cancellation", async () => {
    const owner = await user("retry");
    const oldId = await place(owner.base.id, owner.cookie, { clientOrderId: "retry-old" });
    const first = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: LOWER_PRICE, clientOrderId: "retry-new" });
    const second = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: LOWER_PRICE, clientOrderId: "retry-new" });
    expect([first.statusCode, second.statusCode]).toEqual([HTTP.created, HTTP.ok]);
    expect((second.json() as { id: string }).id).toBe((first.json() as { id: string }).id);
    expect(await db.selectFrom("orders").select("id").where("account_id", "=", owner.base.id).execute()).toHaveLength(TWO_ORDERS);
  });

  it("rejects a reused replacement key with a different price", async () => {
    const owner = await user("reuse");
    const oldId = await place(owner.base.id, owner.cookie, { clientOrderId: "reuse-old" });
    const first = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: LOWER_PRICE, clientOrderId: "reuse-new" });
    const reused = await replace(owner.base.id, oldId, { cookie: owner.cookie, limitPrice: ORIGINAL_PRICE, clientOrderId: "reuse-new" });
    expect(first.statusCode).toBe(HTTP.created);
    expect(reused.statusCode).toBe(HTTP.conflict);
    expect(reused.json()).toMatchObject({ code: "ORDER_IDEMPOTENCY_KEY_REUSED" });
  });

  it("another user's order is not found", async () => {
    const owner = await user("private-owner");
    const other = await user("private-other");
    const oldId = await place(owner.base.id, owner.cookie, { clientOrderId: "private-old" });
    const response = await replace(other.base.id, oldId, { cookie: other.cookie, limitPrice: LOWER_PRICE, clientOrderId: "private-new" });
    expect(response.statusCode).toBe(HTTP.notFound);
  });
});

describe("POST conditional replace", () => {
  it("updates an active trigger in place, preserving its id", async () => {
    const owner = await user("cond");
    const row = await db.insertInto("conditional_orders").values({ account_id: owner.base.id, client_request_id: "cond-1", symbol: SYMBOL, kind: "stop_loss", trigger_price: 44_000, order_type: "MKT", qty: QTY, created_at: NOW, eligible_from: NOW, expires_on: "2030-04-15" }).returning("id").executeTakeFirstOrThrow();
    const response = await call(`/accounts/${owner.base.id}/conditional-orders/${row.id}/replace`, owner.cookie, { triggerPrice: 43_500 });
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.json()).toMatchObject({ id: row.id, triggerPrice: 43_500 });
  });

  it("rejects a stop-loss trigger at or above the take-profit leg", async () => {
    const owner = await user("oco");
    const group = randomUUID();
    const rows = await db.insertInto("conditional_orders").values([
      { account_id: owner.base.id, client_request_id: "oco", symbol: SYMBOL, kind: "stop_loss", trigger_price: 44_000, order_type: "MKT", qty: QTY, oco_group_id: group, created_at: NOW, eligible_from: NOW, expires_on: "2030-04-15" },
      { account_id: owner.base.id, client_request_id: "oco", symbol: SYMBOL, kind: "take_profit", trigger_price: 48_000, order_type: "MKT", qty: QTY, oco_group_id: group, created_at: NOW, eligible_from: NOW, expires_on: "2030-04-15" },
    ]).returning(["id", "kind"]).execute();
    const stop = rows.find((row) => row.kind === "stop_loss")!;
    const response = await call(`/accounts/${owner.base.id}/conditional-orders/${stop.id}/replace`, owner.cookie, { triggerPrice: 48_000 });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "CONDITIONAL_OCO_ORDER" });
    const saved = await db.selectFrom("conditional_orders").select("trigger_price").where("id", "=", stop.id).executeTakeFirstOrThrow();
    expect(saved.trigger_price).toBe(ORIGINAL_TRIGGER);
  });

  it("rejects a triggered conditional order without changing it", async () => {
    const owner = await user("triggered");
    const triggeredOrderId = await place(owner.base.id, owner.cookie, { clientOrderId: "triggered-parent" });
    const row = await db.insertInto("conditional_orders").values({
      account_id: owner.base.id, client_request_id: "triggered-cond", symbol: SYMBOL, kind: "stop_loss",
      trigger_price: 44_000, order_type: "MKT", qty: QTY, status: "triggered", triggered_order_id: triggeredOrderId,
      created_at: NOW, eligible_from: NOW, expires_on: "2030-04-15",
    }).returning("id").executeTakeFirstOrThrow();
    const response = await call(`/accounts/${owner.base.id}/conditional-orders/${row.id}/replace`, owner.cookie, { triggerPrice: 43_500 });
    expect(response.statusCode).toBe(HTTP.conflict);
    expect(response.json()).toMatchObject({ code: "CONDITIONAL_NOT_ACTIVE" });
    const saved = await db.selectFrom("conditional_orders").select("trigger_price").where("id", "=", row.id).executeTakeFirstOrThrow();
    expect(saved.trigger_price).toBe(ORIGINAL_TRIGGER);
  });
});

describe("POST order replace on a derivatives account (FR4, BR-116)", () => {
  it("cancels the open futures LO and places the new price in one step", async () => {
    const owner = await user("fut-drag");
    const oldId = await placeFutures(owner.derivatives.id, owner.cookie, { clientOrderId: "fd-1", quantity: 1, limitPrice: FUT_REF_PRICE });
    const response = await replace(owner.derivatives.id, oldId, { cookie: owner.cookie, limitPrice: FUT_LOWER_PRICE, clientOrderId: "fd-2" });
    expect(response.statusCode).toBe(HTTP.created);
    expect((await orderState(oldId)).status).toBe("cancelled");
    expect(response.json()).toMatchObject({ symbol: FUT_SYMBOL, limitPrice: FUT_LOWER_PRICE, status: "open" });
  });

  it("FRF5: a new price that needs more margin than is free answers 422 and keeps the old order open", async () => {
    const owner = await user("fut-drag-margin");
    const oldId = await placeFutures(owner.derivatives.id, owner.cookie, { clientOrderId: "fdm-1", quantity: FUT_MARGIN_QTY, limitPrice: FUT_REF_PRICE });
    const response = await replace(owner.derivatives.id, oldId, { cookie: owner.cookie, limitPrice: FUT_OVER_MARGIN_PRICE, clientOrderId: "fdm-2" });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_MARGIN_INSUFFICIENT" });
    expect(await orderState(oldId)).toMatchObject({ status: "open", limit_price: FUT_REF_PRICE });
  });

  it("international accounts still answer ORDER_REPLACE_UNSUPPORTED", async () => {
    const owner = await user("intl-drag");
    const opened = await call("/trading/accounts/international", owner.cookie);
    expect(opened.statusCode).toBe(HTTP.created);
    const intlId = (opened.json() as { account: { id: string } }).account.id;
    const response = await replace(intlId, randomUUID(), { cookie: owner.cookie, limitPrice: INTL_TEST_PRICE, clientOrderId: "intl-new" });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_REPLACE_UNSUPPORTED" });
  });
});

describe("POST conditional replace on a derivatives account (FR4)", () => {
  it("moves a short's buy stop-loss trigger and validates OCO order by side", async () => {
    const owner = await user("fut-cond-drag");
    await seedTestFuturesPosition(db, {
      accountId: owner.derivatives.id, symbol: FUT_SYMBOL, side: "sell", quantity: 1, price: FUT_REF_PRICE, tradingDate: DATE, occurredAt: NOW,
    });
    const created = await call(`/accounts/${owner.derivatives.id}/conditional-orders`, owner.cookie, {
      clientRequestId: "fcd-1",
      symbol: FUT_SYMBOL,
      quantity: 1,
      stopLoss: { triggerPrice: FUT_STOP_PRICE, orderType: "MKT" },
      takeProfit: { triggerPrice: FUT_TAKE_PRICE, orderType: "MKT" },
    });
    expect(created.statusCode).toBe(HTTP.created);
    const stop = (created.json() as { conditionalOrders: { id: string; kind: string }[] }).conditionalOrders.find((row) => row.kind === "stop_loss")!;
    const moved = await call(`/accounts/${owner.derivatives.id}/conditional-orders/${stop.id}/replace`, owner.cookie, { triggerPrice: FUT_STOP_MOVED_PRICE });
    expect(moved.statusCode).toBe(HTTP.ok);
    expect(moved.json()).toMatchObject({ id: stop.id, side: "buy", triggerPrice: FUT_STOP_MOVED_PRICE });
    const crossed = await call(`/accounts/${owner.derivatives.id}/conditional-orders/${stop.id}/replace`, owner.cookie, { triggerPrice: FUT_CROSSED_STOP_PRICE });
    expect(crossed.statusCode).toBe(HTTP.unprocessable);
    expect(crossed.json()).toMatchObject({ code: "CONDITIONAL_OCO_ORDER" });
  });
});
