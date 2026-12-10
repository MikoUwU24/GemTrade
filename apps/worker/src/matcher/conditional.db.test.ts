import { randomUUID } from "node:crypto";

import { closeDb, createDb, type DB } from "@gemtrade/db";
import { type BarInput, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  type BaseOrderContext,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  insertConditionalOrders,
  loadPriceLimits,
  loadRuleSet,
  loadTradableInstrument,
  postJournal,
  settleAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import type { Insertable } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { conditionalClientOrderId, triggerConditionalCandidate, triggerConditionalsOnBar } from "./conditional-trigger.js";
import type { MatcherDeps } from "./matcher-deps.js";
import { runMatcher } from "./matcher.js";
import { OrderFailureTracker } from "./order-failures.js";
import { PhaseTimeline } from "./phase-timeline.js";
import { silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL, waitUntil } from "./test-support.js";

const DOMAIN = "wk-cond.example";
const PREFIX = "WKC";
const TRADE_DATE = "2030-03-04";
const SETTLE_DATE = "2030-03-06";
const NOW = new Date("2030-03-04T03:05:30.000Z"); // 10:05:30 VN
const CREATED_AT = new Date("2030-03-04T03:00:00.000Z");
const ELIGIBLE_FROM = new Date("2030-03-04T03:01:00.000Z");
const REF = 45_000;
const CEIL = 48_150;
const FLOOR = 41_850;
const STOP_TRIGGER = 44_000;
const TAKE_TRIGGER = 46_000;
const QTY = 100;
const SYS_STATE_KEY = "sys:state";
const HOSE_PHASE_FIELD = "phase:HOSE";
const ID_SLICE = 8;
const TICK = 50;
const GAP = 1_000;
const PARENT_QTY = 500;
const PARENT_FILLED = 300;
const REDIS_PAIR = 2;
const MATCHER_ONLY = 1;
const MATCHER_AND_LISTENER = 2;
const SYMBOLS = Array.from({ length: 12 }, (_unused, index) => `${PREFIX}${String(index + 1)}`);

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);

type ConditionalInsert = Insertable<DB["conditional_orders"]>;

function vn(time: string, date = TRADE_DATE): number {
  return Date.parse(`${date}T${time}:00+07:00`);
}

function bar(time: string, prices: { low: number; high: number }, date = TRADE_DATE): BarInput {
  return { startMs: vn(time, date), open: REF, high: prices.high, low: prices.low, close: prices.low, volume: 50_000 };
}

function continuousTimeline(): PhaseTimeline {
  const timeline = new PhaseTimeline();
  timeline.record({ market: "HOSE", phase: "CONT", ts: vn("09:15") });
  timeline.record({ market: "HOSE", phase: "CONT", ts: vn("09:15", SETTLE_DATE) });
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

async function account(email: string, shares: { available?: number; pending?: number }) {
  const userId = await createVerifiedTestUser(db, `${email}@${DOMAIN}`);
  const accountId = (await ensureBaseAccount(db, { userId, now: CREATED_AT })).id;
  return { userId, accountId, shares };
}

async function grantShares(
  accountId: string,
  symbol: string,
  shares: { readonly available?: number; readonly pending?: number },
): Promise<void> {
  const postings: Parameters<typeof postJournal>[1]["postings"][number][] = [];
  if (shares.available !== undefined) {
    postings.push(
      { accountId, bucket: "sec.available" as const, unit: symbol, amount: shares.available, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market" as const, unit: symbol, amount: -shares.available, availableOn: null },
    );
  }
  if (shares.pending !== undefined) {
    postings.push(
      { accountId, bucket: "sec.pending" as const, unit: symbol, amount: shares.pending, availableOn: SETTLE_DATE },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market" as const, unit: symbol, amount: -shares.pending, availableOn: null },
    );
  }
  await db.transaction().execute((trx) =>
    postJournal(trx, {
      accountId,
      kind: "account_open",
      refType: "account",
      refId: accountId,
      tradingDate: TRADE_DATE,
      occurredAt: CREATED_AT,
      idempotencyKey: `cond-seed:${accountId}:${symbol}`,
      postings,
    }),
  );
}

async function holder(email: string, symbol: string, shares: { available?: number; pending?: number }) {
  const created = await account(email, shares);
  await grantShares(created.accountId, symbol, shares);
  return created;
}

async function insertConditional(accountId: string, symbol: string, overrides: Partial<ConditionalInsert> = {}) {
  const [row] = await db.transaction().execute((trx) =>
    insertConditionalOrders(trx, [
      {
        account_id: accountId,
        client_request_id: `req-${randomUUID().slice(0, ID_SLICE)}`,
        symbol,
        kind: "stop_loss",
        trigger_price: STOP_TRIGGER,
        order_type: "LO",
        limit_price: STOP_TRIGGER,
        qty: QTY,
        created_at: CREATED_AT,
        eligible_from: ELIGIBLE_FROM,
        expires_on: "2030-04-15",
        ...overrides,
      },
    ]),
  );
  return row!;
}

async function runBar(symbol: string, input: BarInput, options: { timeline?: PhaseTimeline; channel?: string } = {}) {
  return triggerConditionalsOnBar(deps(options.channel), {
    symbol,
    bar: input,
    timeline: options.timeline ?? continuousTimeline(),
    market: "HOSE",
    failures: new OrderFailureTracker(silentLog),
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

async function baseContext(symbol: string): Promise<BaseOrderContext> {
  const instrument = (await loadTradableInstrument(db, symbol))!;
  const rules = await loadRuleSet(db, TRADE_DATE);
  const limits = (await loadPriceLimits(db, { instrument, tradingDate: TRADE_DATE, rules }))!;
  return { instrument, rules, limits, phase: "CONT" };
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of SYMBOLS) {
    await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
    await db
      .insertInto("reference_prices")
      .values([TRADE_DATE, SETTLE_DATE].map((date) => ({ symbol, trading_date: date, ref: REF, ceil: CEIL, floor: FLOOR, source: "test" })))
      .execute();
  }
});

afterEach(async () => {
  // sys:state is shared by every worker suite on db 14; never leave a phase behind.
  await redis.hdel(SYS_STATE_KEY, HOSE_PHASE_FIELD);
});

afterAll(async () => {
  for (const symbol of SYMBOLS) await redis.del(`quote:${symbol}`);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("conditional trigger on a continuous bar", () => {
  it("stop-loss LO whose trigger the bar low touches places one conditional sell, marks it triggered and notifies once", async () => {
    const symbol = SYMBOLS[0]!;
    const { userId, accountId } = await holder("t1", symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol);

    const outcome = await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }));

    expect(outcome).toEqual({ triggered: 1, rejected: 0, deferred: 0, cancelled: 0 });
    const orders = await ordersOf(accountId);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      client_order_id: `cond-${conditional.id}`,
      origin: "conditional",
      side: "sell",
      type: "LO",
      qty: QTY,
      limit_price: STOP_TRIGGER,
    });
    expect(await conditionalRow(conditional.id)).toMatchObject({
      status: "triggered",
      triggered_order_id: orders[0]!.id,
      triggered_bar_ts: new Date(vn("10:05")),
    });
    const notifications = await notificationsOf(userId);
    expect(notifications.map((notification) => notification.type)).toEqual(["conditional_triggered"]);
    expect(notifications[0]!.payload).toMatchObject({ conditionalOrderId: conditional.id, symbol, orderId: orders[0]!.id });
  });

  it("does nothing when the bar low stays above the stop trigger", async () => {
    const symbol = SYMBOLS[1]!;
    const { accountId } = await holder("t2", symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol);

    const outcome = await runBar(symbol, bar("10:05", { low: STOP_TRIGGER + TICK, high: 44_500 }));

    expect(outcome.triggered).toBe(0);
    expect((await conditionalRow(conditional.id)).status).toBe("active");
    expect(await ordersOf(accountId)).toHaveLength(0);
  });
});

describe("exactly once (RF1, BR-138)", () => {
  it("a stale active snapshot evaluated twice on the same bar places one order and one notification", async () => {
    const symbol = SYMBOLS[2]!;
    const { userId, accountId } = await holder("x1", symbol, { available: QTY });
    const snapshot = await insertConditional(accountId, symbol);
    const context = await baseContext(symbol);
    const touching = bar("10:05", { low: STOP_TRIGGER, high: 44_500 });

    const first = await triggerConditionalCandidate(deps(), { row: snapshot, bar: touching, context, tradingDate: TRADE_DATE });
    const second = await triggerConditionalCandidate(deps(), { row: snapshot, bar: touching, context, tradingDate: TRADE_DATE });

    expect([first, second]).toEqual(["triggered", "skipped"]);
    expect(await ordersOf(accountId)).toHaveLength(1);
    expect(await notificationsOf(userId)).toHaveLength(1);
  });

  it("a conditional forced back to active cannot place a second order: the cond-<id> client id is unique", async () => {
    const symbol = SYMBOLS[3]!;
    const { accountId } = await holder("x2", symbol, { available: QTY + QTY });
    const conditional = await insertConditional(accountId, symbol);
    await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }));
    await db
      .updateTable("conditional_orders")
      .set({ status: "active", triggered_order_id: null })
      .where("id", "=", conditional.id)
      .execute();

    await runBar(symbol, bar("10:06", { low: STOP_TRIGGER, high: 44_500 }));

    const orders = await ordersOf(accountId);
    expect(orders.map((order) => order.client_order_id)).toEqual([conditionalClientOrderId(conditional.id)]);
  });

  it("the same bar entry twice on the stream and a matcher restart on the next bar still give one order", async () => {
    const symbol = SYMBOLS[4]!;
    const { userId, accountId } = await holder("x3", symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol);
    await redis.hset(SYS_STATE_KEY, HOSE_PHASE_FIELD, JSON.stringify({ phase: "CONT", ts: vn("09:15") }));
    const stream = `test:bars:${randomUUID()}`;
    const touching = bar("10:05", { low: STOP_TRIGGER, high: 44_500 });

    const firstLast = await xaddBars(stream, symbol, [touching, touching]);
    await runMatcherUntilDrained({ stream, lastId: firstLast });
    const secondLast = await xaddBars(stream, symbol, [bar("10:06", { low: STOP_TRIGGER - GAP, high: 44_500 })]);
    await runMatcherUntilDrained({ stream, lastId: secondLast });

    expect((await conditionalRow(conditional.id)).status).toBe("triggered");
    expect(await ordersOf(accountId)).toHaveLength(1);
    const conditionalNotices = (await notificationsOf(userId)).filter((notice) => notice.type.startsWith("conditional_"));
    expect(conditionalNotices).toHaveLength(1);
  });
});

async function xaddBars(stream: string, symbol: string, bars: readonly BarInput[]): Promise<string> {
  let lastId = "";
  for (const entry of bars) {
    lastId = (await redis.xadd(
      stream,
      "*",
      "v",
      "1",
      "sym",
      symbol,
      "b",
      JSON.stringify([entry.startMs, entry.open, entry.high, entry.low, entry.close, entry.volume]),
      "closed",
      "true",
    ))!;
  }
  return lastId;
}

async function groupDrained(stream: string, group: string, lastId: string): Promise<boolean> {
  const groups = (await redis.xinfo("GROUPS", stream)) as unknown[][];
  for (const fields of groups) {
    const info = new Map<string, unknown>();
    for (let index = 0; index < fields.length; index += REDIS_PAIR) info.set(String(fields[index]), fields[index + 1]);
    if (info.get("name") === group) return Number(info.get("pending")) === 0 && info.get("last-delivered-id") === lastId;
  }
  return false;
}

/** A fresh matcher process (new timeline, new failure tracker) that runs until every entry up to `lastId` is acked. */
async function runMatcherUntilDrained(input: {
  stream: string;
  lastId: string;
  until?: () => Promise<boolean>;
  log?: MatcherDeps["log"];
  channel?: string;
}): Promise<void> {
  const group = `g-${randomUUID()}`;
  const channel = input.channel ?? `test:to:${randomUUID()}`;
  await redis.xgroup("CREATE", input.stream, group, "0", "MKSTREAM");
  const controller = new AbortController();
  const running = runMatcher(
    {
      db,
      redis,
      subscriber: sub,
      rules: (date) => loadRuleSet(db, date),
      now: () => NOW,
      marketClockMode: "live",
      log: input.log ?? silentLog,
      stream: input.stream,
      group,
      consumer: "cond-test",
      blockMs: 50,
      graceMs: 0,
      channels: { tradeOrders: channel, sysSession: `test:sys:${randomUUID()}` },
    },
    controller.signal,
  );
  try {
    await waitUntil(async () => {
      const reply = (await redis.pubsub("NUMSUB", channel)) as [string, number];
      return Number(reply[1]) >= (input.channel === undefined ? MATCHER_ONLY : MATCHER_AND_LISTENER);
    }, `the matcher subscription on ${channel}`);
    await waitUntil(() => groupDrained(input.stream, group, input.lastId), "the matcher to ack every bar");
    if (input.until !== undefined) await waitUntil(input.until, "the expected conditional state");
  } finally {
    controller.abort();
    await running;
    await sub.unsubscribe();
  }
}

describe("continuous-session gate through the matcher (RF2, BR-136)", () => {
  it.each([
    { name: "HOSE 09:15 ATO auction bar", phase: "CONT", phaseTs: "09:15", barTime: "09:15" },
    { name: "BREAK bar", phase: "BREAK", phaseTs: "11:30", barTime: "11:35" },
    { name: "ATC bar", phase: "ATC", phaseTs: "14:30", barTime: "14:31" },
  ])("does not trigger on the $name", async ({ phase, phaseTs, barTime }) => {
    const symbol = SYMBOLS[5]!;
    const { accountId } = await holder(`g-${barTime.replace(":", "")}`, symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol, { eligible_from: new Date(vn("09:00")) });
    await redis.hset(SYS_STATE_KEY, HOSE_PHASE_FIELD, JSON.stringify({ phase, ts: vn(phaseTs) }));
    const stream = `test:bars:${randomUUID()}`;
    const lastId = await xaddBars(stream, symbol, [bar(barTime, { low: STOP_TRIGGER - GAP, high: 44_500 })]);

    await runMatcherUntilDrained({ stream, lastId });

    expect((await conditionalRow(conditional.id)).status).toBe("active");
    await db.deleteFrom("conditional_orders").where("id", "=", conditional.id).execute();
  });
});

describe("continuous-session gate: unknown phase, HNX fallback, first CONT bar", () => {
  it("does not trigger with an unknown phase (no sys:state) and logs a warning", async () => {
    const symbol = SYMBOLS[6]!;
    const { accountId } = await holder("g-unknown", symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol);
    await redis.hdel(SYS_STATE_KEY, HOSE_PHASE_FIELD);
    const warnings: string[] = [];
    const log = { ...silentLog, warn: (_data: unknown, message?: string) => warnings.push(message ?? "") };
    const stream = `test:bars:${randomUUID()}`;
    const lastId = await xaddBars(stream, symbol, [bar("10:05", { low: STOP_TRIGGER - GAP, high: 44_500 })]);

    await runMatcherUntilDrained({ stream, lastId, log });

    expect((await conditionalRow(conditional.id)).status).toBe("active");
    expect(warnings.some((message) => message.includes("session phase unknown"))).toBe(true);
  });

  it("triggers an HNX conditional using the HOSE phase when only HOSE session events exist (replay)", async () => {
    const symbol = `${PREFIX}HNX`;
    await createTestInstrument(db, { symbol, exchange: "HNX", kind: "stock" });
    await db
      .insertInto("reference_prices")
      .values({ symbol, trading_date: TRADE_DATE, ref: REF, ceil: 49_500, floor: 40_500, source: "test" })
      .execute();
    const { accountId } = await holder("g-hnx", symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol, { trigger_price: 44_000, limit_price: 44_000 });
    await redis.hset(SYS_STATE_KEY, HOSE_PHASE_FIELD, JSON.stringify({ phase: "CONT", ts: vn("09:15") }));
    const stream = `test:bars:${randomUUID()}`;
    const lastId = await xaddBars(stream, symbol, [bar("10:05", { low: STOP_TRIGGER, high: 44_500 })]);

    await runMatcherUntilDrained({ stream, lastId });

    expect((await conditionalRow(conditional.id)).status).toBe("triggered");
  });

  it("triggers on the first CONT bar after the auction (09:16)", async () => {
    const symbol = SYMBOLS[5]!;
    const { accountId } = await holder("g-0916", symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol, { eligible_from: new Date(vn("09:00")) });
    await redis.hset(SYS_STATE_KEY, HOSE_PHASE_FIELD, JSON.stringify({ phase: "CONT", ts: vn("09:15") }));
    const stream = `test:bars:${randomUUID()}`;
    const lastId = await xaddBars(stream, symbol, [bar("09:16", { low: STOP_TRIGGER, high: 44_500 })]);

    await runMatcherUntilDrained({ stream, lastId });

    expect((await conditionalRow(conditional.id)).status).toBe("triggered");
  });
});

describe("settlement gate (RF3, R6, BR-139)", () => {
  it("defers while the shares are pending, then triggers on the first touching bar after settle-t2", async () => {
    const symbol = SYMBOLS[7]!;
    const { accountId } = await holder("s1", symbol, { pending: QTY });
    const conditional = await insertConditional(accountId, symbol);

    const before = await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }));
    expect(before).toMatchObject({ triggered: 0, deferred: 1 });
    expect((await conditionalRow(conditional.id)).status).toBe("active");

    await settleAccount(db, { accountId, tradingDate: SETTLE_DATE, now: NOW });
    const after = await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }, SETTLE_DATE));

    expect(after).toMatchObject({ triggered: 1, deferred: 0 });
    expect((await conditionalRow(conditional.id)).status).toBe("triggered");
  });

  it("rejects with ORDER_POSITION_INSUFFICIENT and notifies when the shares were sold elsewhere", async () => {
    const symbol = SYMBOLS[8]!;
    const { userId, accountId } = await account("s2", {});
    const conditional = await insertConditional(accountId, symbol);

    const outcome = await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }));

    expect(outcome.rejected).toBe(1);
    expect(await conditionalRow(conditional.id)).toMatchObject({ status: "rejected", reject_code: "ORDER_POSITION_INSUFFICIENT" });
    expect(await ordersOf(accountId)).toHaveLength(0);
    const notifications = await notificationsOf(userId);
    expect(notifications.map((notification) => notification.type)).toEqual(["conditional_rejected"]);
    expect(notifications[0]!.payload).toMatchObject({ rejectCode: "ORDER_POSITION_INSUFFICIENT" });
  });
});

describe("OCO (RF4)", () => {
  it("stop side triggers and the take-profit sibling is cancelled (oco_sibling) in the same transaction", async () => {
    const symbol = SYMBOLS[9]!;
    const { accountId } = await holder("o1", symbol, { available: QTY });
    const group = randomUUID();
    const stop = await insertConditional(accountId, symbol, { oco_group_id: group });
    const take = await insertConditional(accountId, symbol, {
      oco_group_id: group,
      kind: "take_profit",
      trigger_price: TAKE_TRIGGER,
      limit_price: TAKE_TRIGGER,
      client_request_id: stop.client_request_id,
    });

    await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }));

    const [stopAfter, takeAfter] = [await conditionalRow(stop.id), await conditionalRow(take.id)];
    expect(stopAfter.status).toBe("triggered");
    expect(takeAfter).toMatchObject({ status: "cancelled", cancel_reason: "oco_sibling" });
    expect(takeAfter.updated_at).toEqual(stopAfter.updated_at);
  });
});

describe("attached exits (RF5, R3)", () => {
  it("parent buy filled 300 of 500 gives a child trigger order of 300", async () => {
    const symbol = SYMBOLS[10]!;
    const { accountId } = await holder("p1", symbol, { available: PARENT_FILLED });
    const parentId = randomUUID();
    await insertParentBuy(accountId, symbol, { id: parentId, qty: PARENT_QTY, filled: PARENT_FILLED, status: "partially_filled" });
    const child = await insertConditional(accountId, symbol, { parent_order_id: parentId, qty: PARENT_QTY });

    await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }));

    expect((await conditionalRow(child.id)).status).toBe("triggered");
    const sells = (await ordersOf(accountId)).filter((order) => order.side === "sell");
    expect(sells.map((order) => order.qty)).toEqual([PARENT_FILLED]);
  });

  it("parent cancelled with 0 filled cancels the child (parent_unfilled) and places no order", async () => {
    const symbol = SYMBOLS[10]!;
    const { accountId } = await account("p2", {});
    const parentId = randomUUID();
    await insertParentBuy(accountId, symbol, { id: parentId, qty: PARENT_QTY, filled: 0, status: "cancelled" });
    const child = await insertConditional(accountId, symbol, { parent_order_id: parentId });

    const outcome = await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }));

    expect(outcome.cancelled).toBe(1);
    expect(await conditionalRow(child.id)).toMatchObject({ status: "cancelled", cancel_reason: "parent_unfilled" });
    expect((await ordersOf(accountId)).filter((order) => order.side === "sell")).toHaveLength(0);
  });
});

/** A parent buy row in the given fill state; the fill itself is not under test here. */
async function insertParentBuy(
  accountId: string,
  symbol: string,
  input: { id: string; qty: number; filled: number; status: "partially_filled" | "cancelled" },
): Promise<void> {
  await db
    .insertInto("orders")
    .values({
      id: input.id,
      account_id: accountId,
      client_order_id: `parent-${input.id.slice(0, ID_SLICE)}`,
      symbol,
      market: "HOSE",
      side: "buy",
      type: "LO",
      qty: input.qty,
      filled_qty: input.filled,
      limit_price: 44_500,
      hold_price: 44_500,
      held_cash_remaining: 0,
      request_fingerprint: "test",
      placed_at: CREATED_AT,
      eligible_from: ELIGIBLE_FROM,
      trading_date: TRADE_DATE,
      status: input.status,
    })
    .execute();
}

describe("band check at trigger time (RF9)", () => {
  it("a triggered LO above today's ceiling is rejected with ORDER_PRICE_OUT_OF_BAND, the code POST /orders returns", async () => {
    const symbol = SYMBOLS[11]!;
    const { accountId } = await holder("b1", symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol, { limit_price: CEIL + TICK });

    await runBar(symbol, bar("10:05", { low: STOP_TRIGGER, high: 44_500 }));

    expect(await conditionalRow(conditional.id)).toMatchObject({ status: "rejected", reject_code: "ORDER_PRICE_OUT_OF_BAND" });
  });
});

describe("MKT trigger", () => {
  it("publishes the placed order on trade:orders and the existing market-order path fills it", async () => {
    const channel = `test:to:${randomUUID()}`;
    const listener = new Redis(TEST_VALKEY_URL);
    const published: string[] = [];
    listener.on("message", (_channel: string, message: string) => published.push(message));
    await listener.subscribe(channel);
    const symbol = SYMBOLS[4]!;
    const { accountId } = await holder("m1", symbol, { available: QTY });
    const conditional = await insertConditional(accountId, symbol, { order_type: "MKT", limit_price: null });
    const refTs = new Date(vn("10:04"));
    await db
      .insertInto("ohlcv_1m")
      .values({ symbol, ts: refTs, open: REF, high: REF, low: 44_000, close: 44_000, volume: 50_000 })
      .onConflict((oc) => oc.doNothing())
      .execute();
    await redis.hset(
      `quote:${symbol}`,
      "json",
      JSON.stringify({
        v: 1, sym: symbol, ts: refTs.getTime(), px: 44_000, ref: REF, ceil: CEIL, floor: FLOOR, open: REF, high: REF,
        low: 44_000, chg: -1_000, chgPct: -2.22, vol: 50_000, bid: [], ask: [], session: "CONT",
      }),
    );
    await redis.hset(SYS_STATE_KEY, HOSE_PHASE_FIELD, JSON.stringify({ phase: "CONT", ts: vn("09:15") }));
    const stream = `test:bars:${randomUUID()}`;
    const lastId = await xaddBars(stream, symbol, [bar("10:05", { low: STOP_TRIGGER, high: 44_500 })]);

    await runMatcherUntilDrained({
      stream,
      lastId,
      channel,
      until: async () => {
        const row = await conditionalRow(conditional.id);
        if (row.triggered_order_id === null) return false;
        const order = await db.selectFrom("orders").select("status").where("id", "=", row.triggered_order_id).executeTakeFirstOrThrow();
        return order.status === "filled";
      },
    });

    const orders = await ordersOf(accountId);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ type: "MKT", origin: "conditional", status: "filled", filled_qty: QTY });
    expect(published.map((message) => JSON.parse(message) as unknown)).toEqual([{ v: 1, orderId: orders[0]!.id }]);
    await listener.quit();
    await db.deleteFrom("ohlcv_1m").where("symbol", "=", symbol).execute();
  });
});
