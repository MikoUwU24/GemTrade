import { randomUUID } from "node:crypto";

import type { OrderSide } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import type { BarInput } from "@gemtrade/trading-core";
import {
  createTestFutureContract,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  insertConditionalOrders,
  loadRuleSet,
  seedTestFuturesPosition,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import type { Insertable } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { FuturesMarkBook } from "../risk/futures-mark-book.js";
import { applyBarFill } from "./apply-bar-fill.js";
import { triggerConditionalsOnBar } from "./conditional-trigger.js";
import type { MatcherDeps } from "./matcher-deps.js";
import { OrderFailureTracker } from "./order-failures.js";
import { PhaseTimeline } from "./phase-timeline.js";
import { runMatcherUntilDrained, xaddBars } from "./stream-test-support.js";
import { placeTestFuturesOrder, silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL } from "./test-support.js";

const DOMAIN = "wk-cond-fut.example";
const PREFIX = "WCF";
const FUT = `${PREFIX}F1`;
const TRADE_DATE = "2030-03-04";
const NEXT_DATE = "2030-03-05";
const EXPIRES_ON = "2030-03-21";
const NOW = new Date("2030-03-04T03:05:30.000Z"); // 10:05:30 VN
const CREATED_AT = new Date("2030-03-04T03:00:00.000Z");
const ELIGIBLE_FROM = new Date("2030-03-04T03:01:00.000Z");
const REF = 13_000;
const CEIL = 13_910;
const FLOOR = 12_090;
const DEFAULT_STOP_TRIGGER = 13_200;
const DEFAULT_QTY = 2;
const BAR_VOLUME = 50_000;
const ID_SLICE = 8;
const SYS_STATE_KEY = "sys:state";
const DERIVATIVES_PHASE_FIELD = "phase:DERIVATIVES";

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);

type ConditionalInsert = Insertable<DB["conditional_orders"]>;

function vn(time: string, date = TRADE_DATE): number {
  return Date.parse(`${date}T${time}:00+07:00`);
}

function bar(time: string, prices: { low: number; high: number }, date = TRADE_DATE): BarInput {
  return { startMs: vn(time, date), open: REF, high: prices.high, low: prices.low, close: prices.low, volume: BAR_VOLUME };
}

function derivativesTimeline(): PhaseTimeline {
  const timeline = new PhaseTimeline();
  timeline.record({ market: "DERIVATIVES", phase: "CONT", ts: vn("09:00") });
  return timeline;
}

function deps(channel = `test:to:${randomUUID()}`): MatcherDeps {
  return {
    db,
    redis,
    rules: (date) => loadRuleSet(db, date),
    now: () => NOW,
    log: silentLog,
    channels: { tradeOrders: channel },
  };
}

async function trader(name: string, position: { side: OrderSide; quantity: number }) {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const { derivatives } = await ensurePersonalAccounts(db, { userId, now: CREATED_AT });
  await seedTestFuturesPosition(db, {
    accountId: derivatives.id,
    symbol: FUT,
    side: position.side,
    quantity: position.quantity,
    price: REF,
    tradingDate: TRADE_DATE,
    occurredAt: CREATED_AT,
  });
  return { userId, accountId: derivatives.id };
}

async function futuresConditional(accountId: string, overrides: Partial<ConditionalInsert>) {
  const [row] = await db.transaction().execute((trx) =>
    insertConditionalOrders(trx, [
      {
        account_id: accountId,
        client_request_id: `req-${randomUUID().slice(0, ID_SLICE)}`,
        symbol: FUT,
        side: "buy",
        kind: "stop_loss",
        trigger_price: DEFAULT_STOP_TRIGGER,
        order_type: "MKT",
        limit_price: null,
        qty: DEFAULT_QTY,
        created_at: CREATED_AT,
        eligible_from: ELIGIBLE_FROM,
        expires_on: EXPIRES_ON,
        ...overrides,
      },
    ]),
  );
  return row!;
}

function runFuturesBar(input: BarInput, timeline = derivativesTimeline()) {
  return triggerConditionalsOnBar(deps(), {
    symbol: FUT,
    bar: input,
    timeline,
    market: "DERIVATIVES",
    failures: new OrderFailureTracker(silentLog),
    marks: new FuturesMarkBook(),
  });
}

async function conditionalRow(id: string) {
  return db.selectFrom("conditional_orders").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
}

async function ordersOf(accountId: string) {
  return db
    .selectFrom("orders")
    .select(["id", "client_order_id", "origin", "side", "type", "qty", "limit_price", "status", "filled_qty"])
    .where("account_id", "=", accountId)
    .orderBy("placed_at")
    .execute();
}

async function notificationsOf(userId: string) {
  return db.selectFrom("notifications").select(["type", "payload"]).where("user_id", "=", userId).execute();
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestFutureContract(db, { symbol: FUT, lastTradingDate: EXPIRES_ON });
  await db
    .insertInto("reference_prices")
    .values([TRADE_DATE, NEXT_DATE].map((date) => ({ symbol: FUT, trading_date: date, ref: REF, ceil: CEIL, floor: FLOOR, source: "test" })))
    .execute();
});

afterEach(async () => {
  await redis.hdel(SYS_STATE_KEY, DERIVATIVES_PHASE_FIELD);
  await db.deleteFrom("conditional_orders").where("symbol", "=", FUT).execute();
});

afterAll(async () => {
  await redis.del(`quote:${FUT}`);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("futures conditional trigger (FR1, FR2)", () => {
  it("a short's buy stop-loss triggers on the bar high and places one conditional buy of 2", async () => {
    const { accountId, userId } = await trader("short-sl", { side: "sell", quantity: 2 });
    const row = await futuresConditional(accountId, {});
    expect(await runFuturesBar(bar("10:05", { low: 13_050, high: 13_190 }))).toMatchObject({ triggered: 0 });
    expect(await runFuturesBar(bar("10:06", { low: 13_050, high: 13_210 }))).toMatchObject({ triggered: 1 });
    expect(await ordersOf(accountId)).toEqual([
      expect.objectContaining({ side: "buy", qty: 2, origin: "conditional", client_order_id: `cond-${row.id}` }),
    ]);
    expect((await conditionalRow(row.id)).status).toBe("triggered");
    const notifications = await notificationsOf(userId);
    expect(notifications.map((n) => n.type)).toEqual(["conditional_triggered"]);
    expect(notifications[0]?.payload).toMatchObject({ side: "buy", priceScale: 1, triggerPrice: 13_200, quantity: 2 });
  });

  it("a long's sell take-profit triggers on the bar high", async () => {
    const { accountId } = await trader("long-tp", { side: "buy", quantity: 1 });
    await futuresConditional(accountId, { side: "sell", kind: "take_profit", trigger_price: 13_300, qty: 1 });
    expect(await runFuturesBar(bar("10:05", { low: 13_100, high: 13_300 }))).toMatchObject({ triggered: 1 });
  });

  it("trims to the remaining long of 1 when the conditional was for 2", async () => {
    const { accountId, userId } = await trader("trim", { side: "buy", quantity: 1 });
    await futuresConditional(accountId, { side: "sell", kind: "stop_loss", trigger_price: 12_900, qty: 2 });
    await runFuturesBar(bar("10:05", { low: 12_890, high: 13_000 }));
    expect(await ordersOf(accountId)).toEqual([expect.objectContaining({ side: "sell", qty: 1 })]);
    expect((await notificationsOf(userId))[0]?.payload).toMatchObject({ quantity: 1 });
  });

  it("FRF2: rejects with CONDITIONAL_POSITION_CLOSED when the long flipped to a short, and places nothing", async () => {
    const { accountId, userId } = await trader("flipped", { side: "sell", quantity: 1 });
    const row = await futuresConditional(accountId, { side: "sell", kind: "stop_loss", trigger_price: 12_900, qty: 1 });
    expect(await runFuturesBar(bar("10:05", { low: 12_890, high: 13_000 }))).toMatchObject({ rejected: 1 });
    expect(await ordersOf(accountId)).toEqual([]);
    expect(await conditionalRow(row.id)).toMatchObject({ status: "rejected", reject_code: "CONDITIONAL_POSITION_CLOSED" });
    expect((await notificationsOf(userId)).map((n) => n.type)).toEqual(["conditional_rejected"]);
  });
});

describe("reduce-only against closes already open (FR2)", () => {
  it("FR2: two standalone stops on a long of 2 place one close of 2 and reject the other", async () => {
    const { accountId } = await trader("double-stop", { side: "buy", quantity: 2 });
    const first = await futuresConditional(accountId, { side: "sell", kind: "stop_loss", trigger_price: 12_900, qty: 2 });
    const second = await futuresConditional(accountId, { side: "sell", kind: "stop_loss", trigger_price: 12_950, qty: 2 });
    expect(await runFuturesBar(bar("10:05", { low: 12_890, high: 13_000 }))).toMatchObject({ triggered: 1, rejected: 1 });
    const sells = (await ordersOf(accountId)).filter((order) => order.side === "sell");
    expect(sells.reduce((total, order) => total + order.qty, 0)).toBe(DEFAULT_QTY);
    const statuses = [(await conditionalRow(first.id)).status, (await conditionalRow(second.id)).status].sort();
    expect(statuses).toEqual(["rejected", "triggered"]);
  });

  it("FR2: trims to what a resting manual sell leaves open", async () => {
    const { accountId } = await trader("manual-close", { side: "buy", quantity: 2 });
    const rules = await loadRuleSet(db, TRADE_DATE);
    await placeTestFuturesOrder(db, {
      accountId,
      symbol: FUT,
      side: "sell",
      type: "LO",
      quantity: 1,
      limitPrice: CEIL,
      placedAt: CREATED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });
    await futuresConditional(accountId, { side: "sell", kind: "stop_loss", trigger_price: 12_900, qty: 2 });
    await runFuturesBar(bar("10:05", { low: 12_890, high: 13_000 }));
    expect((await ordersOf(accountId)).filter((order) => order.origin === "conditional")).toEqual([
      expect.objectContaining({ side: "sell", qty: 1 }),
    ]);
  });
});

describe("futures conditional exactly-once and OCO (BR-138)", () => {
  it("exactly once: the same bar twice places one order (BR-138)", async () => {
    const { accountId } = await trader("once", { side: "sell", quantity: 2 });
    await futuresConditional(accountId, {});
    const touching = bar("10:05", { low: 13_050, high: 13_210 });
    await runFuturesBar(touching);
    await runFuturesBar(touching);
    expect(await ordersOf(accountId)).toHaveLength(1);
  });

  it("OCO: the stop side triggers and the take-profit sibling is cancelled (oco_sibling)", async () => {
    const { accountId } = await trader("oco", { side: "sell", quantity: 1 });
    const group = randomUUID();
    await futuresConditional(accountId, { qty: 1, oco_group_id: group });
    const take = await futuresConditional(accountId, {
      qty: 1,
      kind: "take_profit",
      trigger_price: 12_800,
      oco_group_id: group,
    });
    await runFuturesBar(bar("10:05", { low: 13_050, high: 13_250 }));
    expect(await conditionalRow(take.id)).toMatchObject({ status: "cancelled", cancel_reason: "oco_sibling" });
  });
});

describe("continuous-session gate through the matcher (FRF3, BR-136)", () => {
  it("does not trigger on an ATC bar, then triggers on the next day's CONT bar", async () => {
    const { accountId } = await trader("gate", { side: "sell", quantity: 1 });
    const row = await futuresConditional(accountId, { qty: 1, eligible_from: new Date(vn("09:00")) });
    await redis.hset(SYS_STATE_KEY, DERIVATIVES_PHASE_FIELD, JSON.stringify({ phase: "ATC", ts: vn("14:30") }));
    const atcStream = `test:bars:${randomUUID()}`;
    const atcLastId = await xaddBars(redis, { stream: atcStream, symbol: FUT, bars: [bar("14:35", { low: 13_050, high: 13_250 })] });

    await runMatcherUntilDrained({ db, redis, sub, now: () => NOW, stream: atcStream, lastId: atcLastId });
    expect((await conditionalRow(row.id)).status).toBe("active");

    await redis.hset(
      SYS_STATE_KEY,
      DERIVATIVES_PHASE_FIELD,
      JSON.stringify({ phase: "CONT", ts: vn("09:00", NEXT_DATE) }),
    );
    const contStream = `test:bars:${randomUUID()}`;
    const contLastId = await xaddBars(redis, {
      stream: contStream,
      symbol: FUT,
      bars: [bar("10:05", { low: 13_050, high: 13_250 }, NEXT_DATE)],
    });

    await runMatcherUntilDrained({
      db,
      redis,
      sub,
      now: () => new Date(vn("10:05", NEXT_DATE)),
      stream: contStream,
      lastId: contLastId,
    });
    expect((await conditionalRow(row.id)).status).toBe("triggered");
    expect(await ordersOf(accountId)).toEqual([
      expect.objectContaining({ side: "buy", qty: 1, origin: "conditional", client_order_id: `cond-${row.id}` }),
    ]);
  });
});

describe("attached exit on a sell parent (FR1, R3)", () => {
  it("skips while parent is unfilled, then triggers buy of 1 after parent fills", async () => {
    const userId = await createVerifiedTestUser(db, `attached@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: CREATED_AT });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const parentId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id,
      symbol: FUT,
      side: "sell",
      type: "LO",
      quantity: 1,
      limitPrice: REF,
      placedAt: CREATED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });
    const child = await futuresConditional(derivatives.id, { side: "buy", parent_order_id: parentId, qty: 1 });

    expect(await runFuturesBar(bar("10:05", { low: 13_050, high: 13_250 }))).toEqual({
      triggered: 0,
      rejected: 0,
      deferred: 0,
      cancelled: 0,
    });
    expect((await conditionalRow(child.id)).status).toBe("active");

    expect(await applyBarFill(deps(), { orderId: parentId, bar: bar("10:06", { low: 12_990, high: 13_010 }) })).toBe("filled");

    expect(await runFuturesBar(bar("10:07", { low: 13_050, high: 13_250 }))).toMatchObject({ triggered: 1 });
    expect((await conditionalRow(child.id)).status).toBe("triggered");
    const buys = (await ordersOf(derivatives.id)).filter((order) => order.side === "buy");
    expect(buys).toEqual([expect.objectContaining({ side: "buy", qty: 1, origin: "conditional" })]);
  });
});
