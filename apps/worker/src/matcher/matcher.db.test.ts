import { randomUUID } from "node:crypto";

import { BASE_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  closeOrder,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  loadRuleSet,
  lockAccount,
  lockOrder,
  postJournal,
  reconcileAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import type { Kysely, Transaction } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { WorkerLogger } from "../publish.js";
import { applyBarFill } from "./apply-bar-fill.js";
import { fillMarketOrderNow } from "./market-order.js";
import { runMatcher } from "./matcher.js";
import { placeTestOrder, silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL, waitForSubscriber, waitUntil } from "./test-support.js";

const DOMAIN = "wk-matcher.example";
const PREFIX = "WKM_";
const SYMBOL = `${PREFIX}S5B`;
const OTHER_SYMBOL = `${PREFIX}S5C`;
const TRADE_DATE = "2026-11-23";
const PLACED_AT = new Date("2026-11-23T03:03:30.000Z"); // 10:03:30 VN → eligible 10:04 VN
const DEFAULT_HIGH = 45_000;
const DEFAULT_LOW = 44_500;
const DEFAULT_CLOSE = 44_700;
const DEFAULT_VOLUME = 5_000;
const DRAIN_WAIT_MS = 250;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);

function vnTime(hhmm: string, date = TRADE_DATE): number {
  return Date.parse(`${date}T${hhmm}:00+07:00`);
}

function makeBar(hhmm: string, overrides: { low?: number; high?: number; close?: number; volume?: number }, date = TRADE_DATE) {
  const startMs = vnTime(hhmm, date);
  return {
    startMs,
    open: 44_900,
    high: overrides.high ?? DEFAULT_HIGH,
    low: overrides.low ?? DEFAULT_LOW,
    close: overrides.close ?? DEFAULT_CLOSE,
    volume: overrides.volume ?? DEFAULT_VOLUME,
  };
}

async function xaddBars(stream: string, bars: readonly ReturnType<typeof makeBar>[], symbol = SYMBOL): Promise<void> {
  for (const b of bars) {
    await redis.xadd(
      stream,
      "*",
      "v",
      "1",
      "sym",
      symbol,
      "b",
      JSON.stringify([b.startMs, b.open, b.high, b.low, b.close, b.volume]),
      "closed",
      "true",
    );
  }
}

async function runUntilDrained(options: {
  stream: string;
  group: string;
  tradeOrdersChannel: string;
  sysSessionChannel: string;
  acknowledge?: (ids: readonly string[]) => Promise<void>;
  log?: WorkerLogger;
  whileRunning?: () => Promise<void>;
  until?: () => Promise<boolean>;
}): Promise<void> {
  try {
    await redis.xgroup("CREATE", options.stream, options.group, "0", "MKSTREAM");
  } catch (error) {
    if (!(error instanceof Error && error.message.includes("BUSYGROUP"))) throw error;
  }
  const controller = new AbortController();
  const promise = runMatcher(
    {
      db,
      redis,
      subscriber: sub,
      rules: (date) => loadRuleSet(db, date),
      now: () => PLACED_AT,
      marketClockMode: "live",
      log: options.log ?? silentLog,
      stream: options.stream,
      group: options.group,
      consumer: "test-consumer",
      blockMs: 50,
      graceMs: 0,
      channels: { tradeOrders: options.tradeOrdersChannel, sysSession: options.sysSessionChannel },
      ...(options.acknowledge === undefined ? {} : { acknowledge: options.acknowledge }),
    },
    controller.signal,
  );
  await waitForSubscriber(redis, options.tradeOrdersChannel);
  await new Promise((r) => setTimeout(r, DRAIN_WAIT_MS));
  if (options.whileRunning !== undefined) {
    await options.whileRunning();
    await new Promise((r) => setTimeout(r, DRAIN_WAIT_MS));
  }
  if (options.until !== undefined) await waitUntil(options.until, "the matcher to reach the expected state");
  controller.abort();
  await promise;
}

async function fills(orderId: string) {
  const rows = await db
    .selectFrom("fills")
    .select(["bar_ts", "qty", "price", "fee", "tax"])
    .where("order_id", "=", orderId)
    .orderBy("bar_ts", "asc")
    .execute();
  return rows.map((r) => ({ barTs: r.bar_ts.toISOString(), quantity: r.qty, price: r.price, fee: r.fee, tax: r.tax }));
}

async function seedMarketReference(): Promise<Date> {
  const refTs = new Date(vnTime("10:02"));
  await db
    .insertInto("ohlcv_1m")
    .values({ symbol: SYMBOL, ts: refTs, open: 44_900, high: 45_000, low: 44_850, close: 45_000, volume: 3_000 })
    .execute();
  await redis.hset(
    `quote:${SYMBOL}`,
    "json",
    JSON.stringify({
      v: 1,
      sym: SYMBOL,
      ts: refTs.getTime(),
      px: 45_000,
      ref: 44_900,
      ceil: 48_000,
      floor: 41_800,
      open: 44_900,
      high: 45_000,
      low: 44_850,
      chg: 100,
      chgPct: 0.22,
      vol: 3_000,
      bid: [],
      ask: [],
      session: "CONT",
    }),
  );
  return refTs;
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of [SYMBOL, OTHER_SYMBOL]) {
    await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
    await db
      .insertInto("reference_prices")
      .values({ symbol, trading_date: TRADE_DATE, ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" })
      .execute();
  }
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("ohlcv_1m").where("symbol", "=", SYMBOL).execute();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("matcher", () => {
  it("fills on the first eligible bar that touches the limit, capped at 10% of volume (BR-40, BR-43)", async () => {
    const userId = await createVerifiedTestUser(db, `m1@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: 1000, limitPrice: 44_500,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    const stream = `test:bars:${randomUUID()}`;
    await xaddBars(stream, [
      makeBar("10:03", { low: 44_000, volume: 50_000 }),
      makeBar("10:04", { low: 44_550, volume: 50_000 }),
      makeBar("10:05", { low: 44_500, volume: 5_000 }),
    ]);
    await runUntilDrained({
      stream, group: `g-${randomUUID()}`,
      tradeOrdersChannel: `test:to:${randomUUID()}`, sysSessionChannel: `test:sys:${randomUUID()}`,
    });

    expect(await fills(orderId)).toEqual([
      { barTs: new Date(vnTime("10:05")).toISOString(), quantity: 500, price: 44_500, fee: 33_375, tax: 0 },
    ]);
    const ord = await db.selectFrom("orders").select(["status", "filled_qty"]).where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(ord).toEqual({ status: "partially_filled", filled_qty: 500 });
    const pos = await db.selectFrom("positions").select(["qty_pending", "qty_available"]).where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_pending: 500, qty_available: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

async function fillJournalCount(orderId: string): Promise<number> {
  const row = await db
    .selectFrom("ledger_journals")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("kind", "=", "order_fill")
    .where("ref_id", "=", orderId)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

async function accountSnapshot(accountId: string, orderId: string) {
  const cash = await db.selectFrom("cash_balances").select(["available", "held"]).where("account_id", "=", accountId).executeTakeFirstOrThrow();
  const order = await db.selectFrom("orders").select(["status", "filled_qty", "held_cash_remaining"]).where("id", "=", orderId).executeTakeFirstOrThrow();
  return { cash, order };
}

// Orders are 1,000 shares on 5,000-volume bars (10% cap = 500), so the first
// delivery leaves them partially_filled and a re-delivery re-runs the match:
// only the (order_id, bar_ts) key and the fill:{order}:{bar} journal key stop a second fill.
const PARTIAL_ORDER_QTY = 1_000;
const CAPPED_FILL_QTY = 500;

describe("matcher redelivery", () => {
  it("redelivered bar does not fill twice", async () => {
    const userId = await createVerifiedTestUser(db, `m2@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: PARTIAL_ORDER_QTY, limitPrice: 44_500,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    const stream = `test:bars:${randomUUID()}`;
    const group = `g-${randomUUID()}`;
    const tradeOrdersChannel = `test:to:${randomUUID()}`;
    const sysSessionChannel = `test:sys:${randomUUID()}`;
    await xaddBars(stream, [makeBar("10:05", { low: 44_500, volume: 5_000 })]);

    let snapshotAfterFirstDelivery: Awaited<ReturnType<typeof accountSnapshot>> | null = null;
    await runUntilDrained({
      stream, group, tradeOrdersChannel, sysSessionChannel,
      acknowledge: async (ids) => {
        if (snapshotAfterFirstDelivery === null) {
          snapshotAfterFirstDelivery = await accountSnapshot(accountId, orderId);
          throw new Error("simulated crash before XACK");
        }
        await redis.xack(stream, group, ...ids);
      },
    });
    await runUntilDrained({ stream, group, tradeOrdersChannel, sysSessionChannel });

    expect(await fills(orderId)).toHaveLength(1);
    expect(await fillJournalCount(orderId)).toBe(1);
    const final = await accountSnapshot(accountId, orderId);
    expect(final).toEqual(snapshotAfterFirstDelivery);
    expect(final.order).toMatchObject({ status: "partially_filled", filled_qty: CAPPED_FILL_QTY });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("matcher revised bar", () => {
  it("revised bar is idempotent per order", async () => {
    const userId = await createVerifiedTestUser(db, `m3@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderA = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: PARTIAL_ORDER_QTY, limitPrice: 44_500,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });
    const orderB = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: PARTIAL_ORDER_QTY, limitPrice: 44_100,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    const stream = `test:bars:${randomUUID()}`;
    await xaddBars(stream, [
      makeBar("10:05", { low: 44_500, volume: 5_000 }),
      makeBar("10:05", { low: 44_100, volume: 5_000 }),
    ]);
    await runUntilDrained({
      stream, group: `g-${randomUUID()}`,
      tradeOrdersChannel: `test:to:${randomUUID()}`, sysSessionChannel: `test:sys:${randomUUID()}`,
    });

    for (const orderId of [orderA, orderB]) {
      expect(await fills(orderId)).toEqual([
        { barTs: new Date(vnTime("10:05")).toISOString(), quantity: CAPPED_FILL_QTY, price: expect.any(Number), fee: expect.any(Number), tax: 0 },
      ]);
      expect(await fillJournalCount(orderId)).toBe(1);
      expect((await accountSnapshot(accountId, orderId)).order).toMatchObject({ status: "partially_filled", filled_qty: CAPPED_FILL_QTY });
    }
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("matcher races", () => {

  it("cancel racing a fill keeps the ledger balanced", async () => {
    const userId = await createVerifiedTestUser(db, `m4@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    const touching = makeBar("10:05", { low: 44_500, volume: 5_000 });
    await Promise.all([
      db.transaction().execute(async (trx) => {
        await lockAccount(trx, accountId);
        const ord = await lockOrder(trx, orderId);
        if (ord && (ord.status === "open" || ord.status === "partially_filled")) {
          await closeOrder(trx, { order: ord, status: "cancelled", now: PLACED_AT });
        }
      }),
      applyBarFill(
        {
          db, redis, rules: (d) => loadRuleSet(db, d), now: () => PLACED_AT, log: silentLog,
          channels: { tradeOrders: `test:to:${randomUUID()}` },
        },
        { orderId, bar: touching },
      ),
    ]);

    const final = await db.selectFrom("orders").select(["status", "held_cash_remaining"]).where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(["cancelled", "filled", "partially_filled"]).toContain(final.status);
    const cashRow = await db.selectFrom("cash_balances").select("held").where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(cashRow.held).toBe(final.held_cash_remaining);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("a bar of another trading date never fills (Ruling 9)", async () => {
    const userId = await createVerifiedTestUser(db, `m5@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    const stream = `test:bars:${randomUUID()}`;
    await xaddBars(stream, [makeBar("10:05", { low: 44_000, volume: 50_000 }, "2026-11-24")]);
    await runUntilDrained({
      stream, group: `g-${randomUUID()}`,
      tradeOrdersChannel: `test:to:${randomUUID()}`, sysSessionChannel: `test:sys:${randomUUID()}`,
    });
    expect(await fills(orderId)).toEqual([]);
  });
});

describe("matcher MKT & sell", () => {

  it("MKT order fills immediately from quote and the latest ohlcv_1m bar (BR-41, Ruling 7)", async () => {
    const userId = await createVerifiedTestUser(db, `m6@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const refTs = await seedMarketReference();
    const mktId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "MKT", quantity: 1000, limitPrice: null,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    await runUntilDrained({
      stream: `test:bars:${randomUUID()}`, group: `g-${randomUUID()}`,
      tradeOrdersChannel: `test:to:${randomUUID()}`, sysSessionChannel: `test:sys:${randomUUID()}`,
    });
    expect(await fills(mktId)).toEqual([
      { barTs: refTs.toISOString(), quantity: 300, price: 45_045, fee: 20_271, tax: 0 },
    ]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("matcher sell", () => {

  it("sell fill credits cash net of fee and tax", async () => {
    const userId = await createVerifiedTestUser(db, `m7@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId, kind: "account_open", refType: "account", refId: accountId,
        tradingDate: TRADE_DATE, occurredAt: PLACED_AT, idempotencyKey: `seed-sell:${accountId}`,
        postings: [
          { accountId, bucket: "sec.available", unit: SYMBOL, amount: 100, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -100, availableOn: null },
        ],
      }),
    );
    const rules = await loadRuleSet(db, TRADE_DATE);
    const sellId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "sell", type: "LO", quantity: 100, limitPrice: 46_000,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });
    const stream = `test:bars:${randomUUID()}`;
    await xaddBars(stream, [makeBar("10:05", { high: 46_000, volume: 5_000 })]);
    await runUntilDrained({
      stream, group: `g-${randomUUID()}`,
      tradeOrdersChannel: `test:to:${randomUUID()}`, sysSessionChannel: `test:sys:${randomUUID()}`,
    });
    expect(await fills(sellId)).toEqual([
      { barTs: new Date(vnTime("10:05")).toISOString(), quantity: 100, price: 46_000, fee: 6_900, tax: 4_600 },
    ]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("matcher auction price bound (review I3)", () => {
  it("an ATC buy on a bar closing above the ceiling fills at the hold price and never over-debits cash", async () => {
    const userId = await createVerifiedTestUser(db, `m8@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const atcPlacedAt = new Date(vnTime("14:31"));
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "ATC", quantity: 100, limitPrice: null,
      placedAt: atcPlacedAt, tradingDate: TRADE_DATE, rules, phase: "ATC",
    });
    const ceilingHold = 4_807_200;

    const stream = `test:bars:${randomUUID()}`;
    await xaddBars(stream, [{ startMs: vnTime("14:45"), open: 49_500, high: 49_500, low: 49_500, close: 49_500, volume: 100 }]);
    await runUntilDrained({
      stream, group: `g-${randomUUID()}`,
      tradeOrdersChannel: `test:to:${randomUUID()}`, sysSessionChannel: `test:sys:${randomUUID()}`,
    });

    expect(await fills(orderId)).toEqual([
      { barTs: new Date(vnTime("14:45")).toISOString(), quantity: 100, price: 48_000, fee: 7_200, tax: 0 },
    ]);
    const cash = await db.selectFrom("cash_balances").select(["available", "held"]).where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(cash).toEqual({ available: BASE_INITIAL_CASH - ceilingHold, held: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("matcher failure isolation (review I4)", () => {
  it("one order that fails deterministically does not block other orders or symbols, and every entry is acked", async () => {
    const userId = await createVerifiedTestUser(db, `m9@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const place = (symbol: string) =>
      placeTestOrder(db, {
        accountId, symbol, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500,
        placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
      });
    const poisoned = await place(SYMBOL);
    const sameBar = await place(SYMBOL);
    const otherSymbol = await place(OTHER_SYMBOL);
    // A hold price below the limit makes every fill of this order throw FillAboveHoldPriceError.
    await db.updateTable("orders").set({ hold_price: 44_000 }).where("id", "=", poisoned).execute();

    const stream = `test:bars:${randomUUID()}`;
    const group = `g-${randomUUID()}`;
    await xaddBars(stream, [makeBar("10:05", { low: 44_500, volume: 5_000 })]);
    await xaddBars(stream, [makeBar("10:05", { low: 44_500, volume: 5_000 })], OTHER_SYMBOL);
    const errors: unknown[] = [];
    await runUntilDrained({
      stream, group,
      tradeOrdersChannel: `test:to:${randomUUID()}`, sysSessionChannel: `test:sys:${randomUUID()}`,
      log: { ...silentLog, error: (data: unknown) => { errors.push(data); } },
    });

    expect(await fills(poisoned)).toEqual([]);
    expect(await fills(sameBar)).toHaveLength(1);
    expect(await fills(otherSymbol)).toHaveLength(1);
    const pending = (await redis.xpending(stream, group)) as [number, ...unknown[]];
    expect(pending[0]).toBe(0);
    expect(errors).toContainEqual(expect.objectContaining({ orderId: poisoned }));
  });
});

describe("matcher poison messages (review I5, m12)", () => {
  it("malformed trade:orders and sys:session payloads are skipped; a valid trade:orders event still fills the MKT order", async () => {
    const userId = await createVerifiedTestUser(db, `m10@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const refTs = await seedMarketReference();
    const tradeOrdersChannel = `test:to:${randomUUID()}`;
    const sysSessionChannel = `test:sys:${randomUUID()}`;
    const warnings: unknown[] = [];
    let mktId = "";

    await runUntilDrained({
      stream: `test:bars:${randomUUID()}`, group: `g-${randomUUID()}`, tradeOrdersChannel, sysSessionChannel,
      log: { ...silentLog, warn: (data: unknown) => { warnings.push(data); } },
      whileRunning: async () => {
        mktId = await placeTestOrder(db, {
          accountId, symbol: SYMBOL, side: "buy", type: "MKT", quantity: 1000, limitPrice: null,
          placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
        });
        await redis.publish(tradeOrdersChannel, "not-json");
        await redis.publish(sysSessionChannel, "{truncated");
        await redis.publish(tradeOrdersChannel, JSON.stringify({ v: 1, orderId: mktId }));
      },
      until: async () => (await fills(mktId)).length > 0,
    });

    expect(await fills(mktId)).toEqual([
      { barTs: refTs.toISOString(), quantity: 300, price: 45_045, fee: 20_271, tax: 0 },
    ]);
    const malformedMessages = 2;
    expect(warnings).toHaveLength(malformedMessages);
  });

  it("a malformed quote does not crash start-up; the MKT order waits for bars", async () => {
    const userId = await createVerifiedTestUser(db, `m11@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    await seedMarketReference();
    await redis.hset(`quote:${SYMBOL}`, "json", "{not json");
    const mktId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "MKT", quantity: 1000, limitPrice: null,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    await runUntilDrained({
      stream: `test:bars:${randomUUID()}`, group: `g-${randomUUID()}`,
      tradeOrdersChannel: `test:to:${randomUUID()}`, sysSessionChannel: `test:sys:${randomUUID()}`,
    });
    expect(await fills(mktId)).toEqual([]);
  });
});

const NOTIF_LIMIT_PRICE = 44_500;
const NOTIF_SINGLE_QTY = 100;
const NOTIF_MKT_QTY = 1_000;
const NOTIF_MKT_FILLED_QTY = 300;
const NOTIF_MKT_PRICE = 45_045;
const NOTIF_ONE = 1;

async function userNotifications(userId: string) {
  return db
    .selectFrom("notifications")
    .select(["id", "type", "payload", "dedupe_key", "created_at"])
    .where("user_id", "=", userId)
    .orderBy("created_at", "asc")
    .execute();
}

function makeDirectDeps(overrides: { db?: Kysely<DB>; now?: () => Date } = {}) {
  return {
    db: overrides.db ?? db,
    redis,
    rules: (tradingDate: string) => loadRuleSet(db, tradingDate),
    now: overrides.now ?? (() => PLACED_AT),
    log: silentLog,
    channels: { tradeOrders: `test:to:${randomUUID()}` },
  };
}

async function subscribeUserChannel(userId: string): Promise<{
  readonly events: Record<string, unknown>[];
  readonly cleanup: () => Promise<void>;
}> {
  const userSub = new Redis(TEST_VALKEY_URL);
  await userSub.select(TEST_VALKEY_DB);
  const events: Record<string, unknown>[] = [];
  const channel = `user:${userId}`;
  userSub.on("message", (channelName, message) => {
    if (channelName === channel) events.push(JSON.parse(message) as Record<string, unknown>);
  });
  await userSub.subscribe(channel);
  await waitForSubscriber(redis, channel);
  return {
    events,
    cleanup: async () => {
      await userSub.unsubscribe(channel);
      await userSub.quit();
    },
  };
}

function createRollbackDatabase(base: Kysely<DB>): Kysely<DB> {
  return new Proxy(base, {
    get(target, property) {
      if (property === "transaction") {
        return () => {
          const builder = target.transaction();
          return {
            execute: async <T>(callback: (trx: Transaction<DB>) => Promise<T>): Promise<T> =>
              builder.execute(async (trx) => {
                await callback(trx);
                throw new Error("simulated fill rollback");
              }),
          };
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

describe("matcher order_filled notification on bar fill (BR-70)", () => {
  it("single fill inserts exactly 1 order_filled notification with exact payload and publishes live event", async () => {
    const userId = await createVerifiedTestUser(db, `n1@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: NOTIF_SINGLE_QTY,
      limitPrice: NOTIF_LIMIT_PRICE, placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });
    const bar = makeBar("10:05", { low: NOTIF_LIMIT_PRICE, volume: DEFAULT_VOLUME });
    const barTsIso = new Date(bar.startMs).toISOString();
    const { events, cleanup } = await subscribeUserChannel(userId);
    try {
      expect(await applyBarFill(makeDirectDeps(), { orderId, bar })).toBe("filled");
      const rows = await userNotifications(userId);
      expect(rows).toHaveLength(NOTIF_ONE);
      expect(rows[0]).toMatchObject({
        type: "order_filled", dedupe_key: `fill:${orderId}:${barTsIso}`, created_at: PLACED_AT,
        payload: {
          orderId, symbol: SYMBOL, side: "buy",
          filledQty: NOTIF_SINGLE_QTY, avgPrice: NOTIF_LIMIT_PRICE, status: "filled",
        },
      });
      await waitUntil(
        async () => events.some((event) => event["evt"] === "notification"),
        "notification event on user channel",
      );
      expect(events).toContainEqual({ evt: "notification", id: rows[0]?.id, type: "order_filled" });
    } finally {
      await cleanup();
    }
  });
});

describe("matcher order_filled notification replay and rollback (BR-70)", () => {
  it("replay of same bar does not create duplicate notification (dedupe_key = fill:{orderId}:{barTs})", async () => {
    const userId = await createVerifiedTestUser(db, `n2@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: PARTIAL_ORDER_QTY,
      limitPrice: NOTIF_LIMIT_PRICE, placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });
    const bar = makeBar("10:05", { low: NOTIF_LIMIT_PRICE, volume: DEFAULT_VOLUME });
    const deps = makeDirectDeps();
    expect(await applyBarFill(deps, { orderId, bar })).toBe("filled");
    expect(await applyBarFill(deps, { orderId, bar })).toBe("duplicate");
    const rows = await userNotifications(userId);
    expect(rows).toHaveLength(NOTIF_ONE);
    expect(rows[0]).toMatchObject({
      type: "order_filled", dedupe_key: `fill:${orderId}:${new Date(bar.startMs).toISOString()}`,
      payload: {
        orderId, symbol: SYMBOL, side: "buy",
        filledQty: CAPPED_FILL_QTY, avgPrice: NOTIF_LIMIT_PRICE, status: "partially_filled",
      },
    });
  });

  it("rollback of fill transaction leaves no notification in DB", async () => {
    const userId = await createVerifiedTestUser(db, `n3@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: NOTIF_SINGLE_QTY,
      limitPrice: NOTIF_LIMIT_PRICE, placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });
    const bar = makeBar("10:05", { low: NOTIF_LIMIT_PRICE, volume: DEFAULT_VOLUME });
    const rollbackDeps = makeDirectDeps({ db: createRollbackDatabase(db) });
    await expect(applyBarFill(rollbackDeps, { orderId, bar })).rejects.toThrow("simulated fill rollback");
    expect(await fills(orderId)).toEqual([]);
    expect(await userNotifications(userId)).toEqual([]);
  });
});

describe("matcher order_filled notification on MKT fill (BR-70)", () => {
  it("MKT order fill inserts order_filled notification and publishes live event", async () => {
    const userId = await createVerifiedTestUser(db, `n4@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const refTs = await seedMarketReference();
    const orderId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "buy", type: "MKT", quantity: NOTIF_MKT_QTY,
      limitPrice: null, placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });
    const { events, cleanup } = await subscribeUserChannel(userId);
    try {
      expect(await fillMarketOrderNow(makeDirectDeps(), orderId)).toBe("filled");
      const rows = await userNotifications(userId);
      expect(rows).toHaveLength(NOTIF_ONE);
      expect(rows[0]).toMatchObject({
        type: "order_filled", dedupe_key: `fill:${orderId}:${refTs.toISOString()}`, created_at: PLACED_AT,
        payload: {
          orderId, symbol: SYMBOL, side: "buy",
          filledQty: NOTIF_MKT_FILLED_QTY, avgPrice: NOTIF_MKT_PRICE, status: "partially_filled",
        },
      });
      await waitUntil(
        async () => events.some((event) => event["evt"] === "notification"),
        "MKT notification event on user channel",
      );
      expect(events).toContainEqual({ evt: "notification", id: rows[0]?.id, type: "order_filled" });
    } finally {
      await cleanup();
    }
  });
});
