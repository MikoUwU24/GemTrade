import { chartOverlaySchema } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { estimateLiquidationPrice, tickSizeAt } from "@gemtrade/trading-core";
import {
  createTestFutureContract, createTestInstrument, createVerifiedTestUser, deleteTestInstruments,
  deleteTestUsers, ensurePersonalAccounts, loadRuleSet, readFuturesAccountState, resolveFuturesAlias,
} from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "chart-overlay.example";
const PREFIX = "COV";
const SYMBOL = "COV1";
const FUTURE = "COVF1";
const NOW = new Date("2030-03-04T03:05:30.000Z");
const BAR = new Date("2030-03-04T03:05:00.000Z");
const NEXT_BAR = new Date("2030-03-04T03:06:00.000Z");
const DATE = "2030-03-04";
const QTY = 1_000;
const PENDING_COUNT = 3;
const FUTURE_MARK = 13_000;
const FUT_QTY = 2;
const FUT_FILLED = 1;
const FUT_BUY_STOP = 13_200;
const FUT_SELL_TAKE = 12_800;
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

async function holder(name: string) {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${String(Date.now())}`;
  await db.insertInto("sessions").values({ user_id: userId, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" }).execute();
  const accounts = await ensurePersonalAccounts(db, { userId, now: NOW });
  return { ...accounts, userId, cookie: `gt_session=${token}` };
}

async function order(
  accountId: string,
  clientOrderId: string,
  input: {
    readonly side: string;
    readonly type?: string;
    readonly symbol?: string;
    readonly market?: string;
    readonly qty?: number;
    readonly status?: string;
    readonly filled?: number;
    readonly price: number | null;
  },
) {
  const row = await db.insertInto("orders").values({
    account_id: accountId, client_order_id: clientOrderId, symbol: input.symbol ?? SYMBOL, market: input.market ?? "HOSE",
    side: input.side, type: input.type ?? "LO", qty: input.qty ?? QTY, limit_price: input.price,
    hold_price: input.side === "buy" ? input.price : null,
    request_fingerprint: clientOrderId, placed_at: NOW, eligible_from: NOW, trading_date: DATE,
    status: input.status ?? "open", filled_qty: input.filled ?? 0,
  }).returning("id").executeTakeFirstOrThrow();
  return row.id;
}

function get(accountId: string, cookie?: string) {
  return app.inject({ method: "GET", url: `${API_PREFIX}/accounts/${accountId}/chart-overlay?symbol=${SYMBOL}`, headers: cookie === undefined ? {} : { cookie } });
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await createTestFutureContract(db, { symbol: FUTURE, lastTradingDate: "2030-03-15" });
  const clock = new FakeClock(NOW);
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => clock.now(), marketClock: () => clock.now(), appOrigin: APP_ORIGIN });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await db.deleteFrom("trading_calendar").where("source", "=", "s13-overlay-test").execute();
  await redis.quit();
  await closeDb(db);
});

describe("GET /accounts/:accountId/chart-overlay", () => {
  it("returns own position, pending orders, grouped fills, conditional, and corporate event", async () => {
    const user = await holder("owner");
    await db.insertInto("positions").values({ account_id: user.base.id, symbol: SYMBOL, qty_available: QTY, avg_cost: 44_500 }).execute();
    const first = await order(user.base.id, "ov-1", { side: "buy", price: 45_000 });
    const second = await order(user.base.id, "ov-2", { side: "sell", price: 46_000, status: "partially_filled", filled: 100 });
    const third = await order(user.base.id, "ov-3", { side: "buy", price: 44_000 });
    const fourth = await order(user.base.id, "ov-4", { side: "buy", price: 45_000, status: "filled", filled: QTY });
    await db.insertInto("fills").values([
      { order_id: first, bar_ts: BAR, qty: 100, price: 44_500, fee: 0, tax: 0 },
      { order_id: third, bar_ts: BAR, qty: 200, price: 44_800, fee: 0, tax: 0 },
      { order_id: fourth, bar_ts: NEXT_BAR, qty: QTY, price: 45_000, fee: 0, tax: 0 },
    ]).execute();
    await db.insertInto("conditional_orders").values({ account_id: user.base.id, client_request_id: "ov-cond", symbol: SYMBOL, kind: "stop_loss", trigger_price: 43_000, order_type: "MKT", qty: 100, created_at: NOW, eligible_from: NOW, expires_on: "2030-04-15" }).execute();
    await db.insertInto("corporate_actions").values({ symbol: SYMBOL, kind: "cash_dividend", ex_date: "2030-03-10", cash_per_share: 500, source: "manual", status: "manual" }).execute();
    await db.insertInto("trading_calendar").values({ date: "2030-03-11", is_trading_day: false, source: "s13-overlay-test" }).execute();

    const response = await get(user.base.id, user.cookie);
    expect(response.statusCode).toBe(HTTP_OK);
    const overlay = chartOverlaySchema.parse(response.json());
    expect(overlay.position).toEqual({ quantity: QTY, avgPrice: 44_500 });
    expect(overlay.pendingOrders).toHaveLength(PENDING_COUNT);
    expect(overlay.pendingOrders.find((pending) => pending.id === second)).toMatchObject({ remainingQuantity: 900, replaceable: false });
    expect(overlay.pendingOrders.find((pending) => pending.id === first)).toMatchObject({ replaceable: true });
    expect(overlay.conditionalOrders).toHaveLength(1);
    expect(overlay.fills).toEqual([
      { barTs: BAR.toISOString(), side: "buy", quantity: 300, avgPrice: 44_700 },
      { barTs: NEXT_BAR.toISOString(), side: "buy", quantity: QTY, avgPrice: 45_000 },
    ]);
    expect(overlay.events.some((event) => event.date === "2030-03-10" && event.kind === "ex_date")).toBe(true);
    expect(overlay.events.some((event) => event.kind === "holiday")).toBe(false);
    expect(overlay.liquidationPrice).toBeNull();
  });

  it("rejects a guest and another user's account (RF12)", async () => {
    const owner = await holder("private-owner");
    const other = await holder("private-other");
    expect((await get(owner.base.id)).statusCode).toBe(HTTP_UNAUTHORIZED);
    const response = await get(owner.base.id, other.cookie);
    expect(response.statusCode).toBe(HTTP_NOT_FOUND);
  });
});

describe("chart overlay period and futures", () => {
  it("does not include fills from an older account period", async () => {
    const user = await holder("period");
    await db.updateTable("paper_accounts").set({ status: "closed", closed_at: NOW }).where("id", "=", user.base.id).execute();
    const current = await db.insertInto("paper_accounts").values({ user_id: user.userId, kind: "base", purpose: "personal", period_no: 2, initial_cash: 1_000_000_000 }).returning("id").executeTakeFirstOrThrow();
    const oldOrder = await order(user.base.id, "old-fill", { side: "buy", price: 44_500, status: "filled", filled: QTY });
    await db.insertInto("fills").values({ order_id: oldOrder, bar_ts: BAR, qty: QTY, price: 44_500, fee: 0, tax: 0 }).execute();
    const response = await get(current.id, user.cookie);
    expect(response.statusCode).toBe(HTTP_OK);
    expect(chartOverlaySchema.parse(response.json()).fills).toEqual([]);
  });

  it("computes the futures liquidation price from the same account state and rules", async () => {
    const user = await holder("futures");
    await db.insertInto("futures_balances").values({ account_id: user.derivatives.id, cash: 60_000_000 }).onConflict((conflict) => conflict.column("account_id").doUpdateSet({ cash: 60_000_000 })).execute();
    await db.insertInto("futures_positions").values({ account_id: user.derivatives.id, symbol: FUTURE, net_qty: 2, avg_price: FUTURE_MARK, last_settle_price: FUTURE_MARK }).execute();
    const state = await readFuturesAccountState(db, { accountId: user.derivatives.id, marks: new Map() });
    const rules = (await loadRuleSet(db, DATE)).futures;
    const expected = estimateLiquidationPrice({ account: state, rules, symbol: FUTURE, tick: tickSizeAt(FUTURE_MARK, rules.tickSizes) });
    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/accounts/${user.derivatives.id}/chart-overlay?symbol=${FUTURE}`, headers: { cookie: user.cookie } });
    expect(response.statusCode).toBe(HTTP_OK);
    expect(chartOverlaySchema.parse(response.json()).liquidationPrice).toBe(expected);
  });

  it("serves the open position behind the continuous futures chart alias", async () => {
    const user = await holder("future-alias");
    const alias = "VN30F1M";
    const front = await resolveFuturesAlias(db, { symbol: alias, tradingDate: DATE });
    expect(front).not.toBeNull();
    await db.insertInto("futures_positions").values({
      account_id: user.derivatives.id, symbol: front!.contract, net_qty: 1, avg_price: FUTURE_MARK, last_settle_price: FUTURE_MARK,
    }).execute();
    const response = await app.inject({
      method: "GET", url: `${API_PREFIX}/accounts/${user.derivatives.id}/chart-overlay?symbol=${alias}`, headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(HTTP_OK);
    expect(chartOverlaySchema.parse(response.json()).position).toEqual({ quantity: 1, avgPrice: FUTURE_MARK });
  });
});

describe("chart overlay futures pending and conditional orders", () => {
  it("marks open derivatives LO pending orders replaceable and returns conditional order sides", async () => {
    const user = await holder("futures-orders");
    const openLo = await order(user.derivatives.id, "fut-lo", {
      symbol: FUTURE, market: "HNX", side: "buy", type: "LO", qty: FUT_QTY, price: FUTURE_MARK,
    });
    const openMkt = await order(user.derivatives.id, "fut-mkt", {
      symbol: FUTURE, market: "HNX", side: "sell", type: "MKT", qty: FUT_QTY, price: null,
    });
    const partialLo = await order(user.derivatives.id, "fut-part", {
      symbol: FUTURE, market: "HNX", side: "buy", type: "LO", qty: FUT_QTY, filled: FUT_FILLED, status: "partially_filled", price: FUTURE_MARK,
    });
    await db.insertInto("conditional_orders").values([
      {
        account_id: user.derivatives.id, client_request_id: "fut-cond-buy", symbol: FUTURE, side: "buy",
        kind: "stop_loss", trigger_price: FUT_BUY_STOP, order_type: "MKT", qty: FUT_QTY, created_at: NOW, eligible_from: NOW, expires_on: "2030-03-15",
      },
      {
        account_id: user.derivatives.id, client_request_id: "fut-cond-sell", symbol: FUTURE, side: "sell",
        kind: "take_profit", trigger_price: FUT_SELL_TAKE, order_type: "MKT", qty: FUT_QTY, created_at: NOW, eligible_from: NOW, expires_on: "2030-03-15",
      },
    ]).execute();

    const response = await app.inject({
      method: "GET", url: `${API_PREFIX}/accounts/${user.derivatives.id}/chart-overlay?symbol=${FUTURE}`, headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(HTTP_OK);
    const overlay = chartOverlaySchema.parse(response.json());
    expect(overlay.pendingOrders.find((pending) => pending.id === openLo)).toMatchObject({ replaceable: true });
    expect(overlay.pendingOrders.find((pending) => pending.id === openMkt)).toMatchObject({ replaceable: false });
    expect(overlay.pendingOrders.find((pending) => pending.id === partialLo)).toMatchObject({ replaceable: false });
    expect(overlay.conditionalOrders).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "stop_loss", side: "buy" }),
      expect.objectContaining({ kind: "take_profit", side: "sell" }),
    ]));
  });
});
