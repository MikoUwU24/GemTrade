import { randomUUID } from "node:crypto";

import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestFutureContract,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  loadRuleSet,
  reconcileAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applyBarFill } from "./apply-bar-fill.js";
import type { MatcherDeps } from "./matcher-deps.js";
import { runMatcher } from "./matcher.js";
import {
  placeTestFuturesOrder,
  placeTestOrder,
  silentLog,
  TEST_DATABASE_URL,
  TEST_VALKEY_DB,
  TEST_VALKEY_URL,
  waitForSubscriber,
  waitUntil,
} from "./test-support.js";

const DOMAIN = "wk-futures-s6.example";
const PREFIX = "S6WF_";
const FUT_SYM = `${PREFIX}F1`;
const STOCK_SYM = `${PREFIX}S1`;
const ORPHAN_FUT_SYM = `${PREFIX}F9`;
const TRADE_DATE = "2026-11-23";
const PLACED_AT = new Date("2026-11-23T03:03:30.000Z"); // 10:03:30 VN -> eligible 10:04
const BAR_1005_MS = Date.parse("2026-11-23T10:05:00+07:00");
const BAR_1006_MS = Date.parse("2026-11-23T10:06:00+07:00");
const BAR_1007_MS = Date.parse("2026-11-23T10:07:00+07:00");
const CASH_AFTER_OPEN = 499_968_950;
const CASH_AFTER_CLOSE = 500_937_815;
// Buy 2 @ 13,000 costs 2 x (20,000 fee + 11,050 tax). Selling 3 @ 13,050 realizes
// 2 x 50 x 10,000 = 1,000,000 and pays 60,000 fee + ceil(391,500,000 x 5 x 1,700 / 1e8) = 33,278 tax.
const CASH_AFTER_FLIP = 500_844_622;
// MKT buy: last 13,010 slipped by 10 bps = ceil(13,023.01) = 13,024; tax ceil(11,070.4) = 11,071.
const MKT_FILL_PRICE = 13_024;
const MKT_FILL_FEE = 20_000;
const MKT_FILL_TAX = 11_071;
const FLIP_FILL_TAX = 33_278;
const CASH_AFTER_MKT = 499_968_929;
const TEST_BLOCK_MS = 50;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);

function makeDeps(channel: string): MatcherDeps {
  return {
    db,
    redis,
    rules: (tradingDate) => loadRuleSet(db, tradingDate),
    now: () => new Date(BAR_1005_MS),
    log: silentLog,
    channels: { tradeOrders: channel },
  };
}

async function futuresPosition(accountId: string, symbol: string) {
  return db
    .selectFrom("futures_positions")
    .select(["net_qty", "avg_price", "last_settle_price"])
    .where("account_id", "=", accountId)
    .where("symbol", "=", symbol)
    .executeTakeFirstOrThrow();
}

async function futuresCash(accountId: string): Promise<number> {
  const row = await db
    .selectFrom("futures_balances")
    .select("cash")
    .where("account_id", "=", accountId)
    .executeTakeFirstOrThrow();
  return row.cash;
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestFutureContract(db, { symbol: FUT_SYM, lastTradingDate: "2026-12-17" });
  await createTestFutureContract(db, { symbol: ORPHAN_FUT_SYM, lastTradingDate: "2026-12-17" });
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: ORPHAN_FUT_SYM, trading_date: TRADE_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
      { symbol: FUT_SYM, trading_date: TRADE_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
      { symbol: STOCK_SYM, trading_date: TRADE_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "dnse" },
    ])
    .execute();
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
  await redis.flushdb();
  await redis.hset(
    "sys:state",
    "phase:DERIVATIVES",
    JSON.stringify({ phase: "CONT", ts: BAR_1005_MS }),
    "phase:HOSE",
    JSON.stringify({ phase: "CONT", ts: BAR_1005_MS }),
  );
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("worker futures fills", () => {
  it("long 1 @ 13,000 fills on touching bar, then closing at 13,100 realizes +1,000,000 (BR-51)", async () => {
    const userId = await createVerifiedTestUser(db, `f1@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: PLACED_AT });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const deps = makeDeps(`test:orders:${randomUUID()}`);

    const openId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id,
      symbol: FUT_SYM,
      side: "buy",
      type: "LO",
      quantity: 1,
      limitPrice: 13_000,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });
    expect(
      await applyBarFill(deps, {
        orderId: openId,
        bar: { startMs: BAR_1005_MS, open: 13_010, high: 13_020, low: 12_990, close: 13_000, volume: 100 },
      }),
    ).toBe("filled");
    expect(await futuresPosition(derivatives.id, FUT_SYM)).toMatchObject({ net_qty: 1, avg_price: 13_000 });
    expect(await futuresCash(derivatives.id)).toBe(CASH_AFTER_OPEN);

    const closeId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id,
      symbol: FUT_SYM,
      side: "sell",
      type: "LO",
      quantity: 1,
      limitPrice: 13_100,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });
    expect(
      await applyBarFill(deps, {
        orderId: closeId,
        bar: { startMs: BAR_1006_MS, open: 13_080, high: 13_120, low: 13_070, close: 13_100, volume: 100 },
      }),
    ).toBe("filled");
    expect(await futuresCash(derivatives.id)).toBe(CASH_AFTER_CLOSE);
    expect(await futuresPosition(derivatives.id, FUT_SYM)).toMatchObject({ net_qty: 0, avg_price: 0 });
    expect(await reconcileAccount(db, derivatives.id)).toEqual([]);
  });
});

describe("worker futures position flip & expiry", () => {

  it("long 2 then sell 3 leaves short 1 at the fill price (BR-51)", async () => {
    const userId = await createVerifiedTestUser(db, `f2@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: PLACED_AT });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const deps = makeDeps(`test:orders:${randomUUID()}`);

    const buyId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id,
      symbol: FUT_SYM,
      side: "buy",
      type: "LO",
      quantity: 2,
      limitPrice: 13_000,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });
    await applyBarFill(deps, {
      orderId: buyId,
      bar: { startMs: BAR_1005_MS, open: 13_000, high: 13_010, low: 12_990, close: 13_000, volume: 100 },
    });

    const flipId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id,
      symbol: FUT_SYM,
      side: "sell",
      type: "LO",
      quantity: 3,
      limitPrice: 13_050,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });
    expect(
      await applyBarFill(deps, {
        orderId: flipId,
        bar: { startMs: BAR_1006_MS, open: 13_050, high: 13_060, low: 13_040, close: 13_050, volume: 100 },
      }),
    ).toBe("filled");
    expect(await futuresPosition(derivatives.id, FUT_SYM)).toMatchObject({ net_qty: -1, avg_price: 13_050 });
    const flipFill = await db
      .selectFrom("fills")
      .select(["price", "qty", "fee", "tax"])
      .where("order_id", "=", flipId)
      .executeTakeFirstOrThrow();
    expect(flipFill).toEqual({ price: 13_050, qty: 3, fee: 60_000, tax: FLIP_FILL_TAX });
    expect(await futuresCash(derivatives.id)).toBe(CASH_AFTER_FLIP);
    expect(await reconcileAccount(db, derivatives.id)).toEqual([]);
  });
});

describe("worker futures expiry on CLOSED", () => {

  it("CLOSED for DERIVATIVES expires open futures orders without a journal", async () => {
    const userId = await createVerifiedTestUser(db, `f3@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: PLACED_AT });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id, symbol: FUT_SYM, side: "buy", type: "LO",
      quantity: 1, limitPrice: 13_000, placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    const controller = new AbortController();
    const sessionChannel = `test:sess:${randomUUID()}`;
    const ordersChannel = `test:orders:${randomUUID()}`;
    const runner = runMatcher(
      {
        db,
        redis,
        subscriber: sub,
        rules: (tradingDate) => loadRuleSet(db, tradingDate),
        now: () => new Date(BAR_1007_MS),
        marketClockMode: "live",
        log: silentLog,
        stream: `test:bars:${randomUUID()}`,
        group: `g:${randomUUID()}`,
        consumer: "c1",
        blockMs: TEST_BLOCK_MS,
        graceMs: 0,
        channels: { sysSession: sessionChannel, tradeOrders: ordersChannel },
      },
      controller.signal,
    );
    await waitForSubscriber(redis, sessionChannel);
    await redis.publish(
      sessionChannel,
      JSON.stringify({ v: 1, kind: "session", market: "DERIVATIVES", phase: "CLOSED", ts: BAR_1007_MS }),
    );
    await waitUntil(async () => {
      const row = await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirst();
      return row?.status === "expired";
    }, "futures order expired on CLOSED");
    controller.abort();
    await runner;
    expect(await reconcileAccount(db, derivatives.id)).toEqual([]);
  });
});

async function seedFuturesMktQuoteAndBar(): Promise<void> {
  await db
    .insertInto("ohlcv_1m")
    .values({
      symbol: FUT_SYM,
      ts: new Date(BAR_1005_MS),
      open: 13_000,
      high: 13_020,
      low: 12_990,
      close: 13_010,
      volume: 200,
    })
    .execute();
  await redis.hset(
    `quote:${FUT_SYM}`,
    "json",
    JSON.stringify({
      v: 1,
      sym: FUT_SYM,
      ts: BAR_1005_MS,
      px: 13_010,
      ref: 13_000,
      ceil: 13_910,
      floor: 12_090,
      open: 13_000,
      high: 13_020,
      low: 12_990,
      chg: 10,
      chgPct: 0.08,
      vol: 200,
      bid: [],
      ask: [],
      session: "CONT",
    }),
  );
}

async function fillFuturesMktViaRunner(mktId: string): Promise<void> {
  const controller = new AbortController();
  const sessionChannel = `test:sess:${randomUUID()}`;
  const ordersChannel = `test:orders:${randomUUID()}`;
  const runner = runMatcher(
    {
      db,
      redis,
      subscriber: sub,
      rules: (tradingDate) => loadRuleSet(db, tradingDate),
      now: () => new Date(BAR_1006_MS),
      marketClockMode: "live",
      log: silentLog,
      stream: `test:bars:${randomUUID()}`,
      group: `g:${randomUUID()}`,
      consumer: "c1",
      blockMs: TEST_BLOCK_MS,
      graceMs: 0,
      channels: { sysSession: sessionChannel, tradeOrders: ordersChannel },
    },
    controller.signal,
  );
  await waitForSubscriber(redis, ordersChannel);
  await redis.publish(ordersChannel, JSON.stringify({ v: 1, orderId: mktId }));
  await waitUntil(async () => {
    const row = await db.selectFrom("orders").select("status").where("id", "=", mktId).executeTakeFirst();
    return row?.status === "filled";
  }, "futures MKT order filled");
  // The fill commits with its status, so polling the status is enough; abort then waits for
  // the runner to drain its in-flight work.
  controller.abort();
  await runner;
}

describe("worker futures MKT & base parity", () => {
  it("futures MKT order fills immediately from quote and latest 1m bar, and base order fills via BasePolicy", async () => {
    const userId = await createVerifiedTestUser(db, `f4@${DOMAIN}`);
    const { base, derivatives } = await ensurePersonalAccounts(db, { userId, now: PLACED_AT });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const deps = makeDeps(`test:orders:${randomUUID()}`);
    await seedFuturesMktQuoteAndBar();

    const mktId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id,
      symbol: FUT_SYM,
      side: "buy",
      type: "MKT",
      quantity: 1,
      limitPrice: null,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });
    const baseId = await placeTestOrder(db, {
      accountId: base.id,
      symbol: STOCK_SYM,
      side: "buy",
      type: "LO",
      quantity: 100,
      limitPrice: 45_000,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });

    await fillFuturesMktViaRunner(mktId);
    const mktFill = await db
      .selectFrom("fills")
      .select(["price", "qty", "fee", "tax"])
      .where("order_id", "=", mktId)
      .executeTakeFirstOrThrow();
    expect(mktFill).toEqual({ price: MKT_FILL_PRICE, qty: 1, fee: MKT_FILL_FEE, tax: MKT_FILL_TAX });
    expect(await futuresCash(derivatives.id)).toBe(CASH_AFTER_MKT);
    expect(await futuresPosition(derivatives.id, FUT_SYM)).toMatchObject({ net_qty: 1, avg_price: MKT_FILL_PRICE });
    expect(
      await applyBarFill(deps, {
        orderId: baseId,
        bar: { startMs: BAR_1006_MS, open: 45_000, high: 45_100, low: 44_900, close: 45_000, volume: 1000 },
      }),
    ).toBe("filled");
    expect(await reconcileAccount(db, derivatives.id)).toEqual([]);
    expect(await reconcileAccount(db, base.id)).toEqual([]);
  });
});

describe("worker futures fill without contract details", () => {
  it("logs a warning naming the order and symbol instead of silently closing (review M3)", async () => {
    const userId = await createVerifiedTestUser(db, `f9@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: PLACED_AT });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id,
      symbol: ORPHAN_FUT_SYM,
      side: "buy",
      type: "LO",
      quantity: 1,
      limitPrice: 13_000,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });
    await db.deleteFrom("future_details").where("symbol", "=", ORPHAN_FUT_SYM).execute();
    const warnings: unknown[] = [];
    const deps = { ...makeDeps(`test:orders:${randomUUID()}`), log: { ...silentLog, warn: (data: unknown) => { warnings.push(data); } } };

    await applyBarFill(deps, {
      orderId,
      bar: { startMs: BAR_1005_MS, open: 13_010, high: 13_020, low: 12_990, close: 13_000, volume: 100 },
    });

    expect(warnings).toEqual([expect.objectContaining({ orderId, symbol: ORPHAN_FUT_SYM })]);
  });
});

const FUT_NOTIF_QTY = 1;
const FUT_NOTIF_PRICE = 13_000;
const FUT_NOTIF_BAR_OPEN = 13_010;
const FUT_NOTIF_BAR_HIGH = 13_020;
const FUT_NOTIF_BAR_LOW = 12_990;
const FUT_NOTIF_BAR_VOL = 100;
const FUT_NOTIF_ONE = 1;

describe("worker futures order_filled notifications (BR-70)", () => {
  it("futures fill inserts 1 order_filled notification with exact payload and dedupe_key", async () => {
    const userId = await createVerifiedTestUser(db, `fn1@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: PLACED_AT });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestFuturesOrder(db, {
      accountId: derivatives.id, symbol: FUT_SYM, side: "buy", type: "LO",
      quantity: FUT_NOTIF_QTY, limitPrice: FUT_NOTIF_PRICE,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });
    const bar = {
      startMs: BAR_1005_MS, open: FUT_NOTIF_BAR_OPEN, high: FUT_NOTIF_BAR_HIGH,
      low: FUT_NOTIF_BAR_LOW, close: FUT_NOTIF_PRICE, volume: FUT_NOTIF_BAR_VOL,
    };
    expect(await applyBarFill(makeDeps(`test:orders:${randomUUID()}`), { orderId, bar })).toBe("filled");

    const rows = await db
      .selectFrom("notifications")
      .select(["type", "payload", "dedupe_key", "created_at"])
      .where("user_id", "=", userId)
      .execute();
    expect(rows).toHaveLength(FUT_NOTIF_ONE);
    expect(rows[0]).toEqual({
      type: "order_filled",
      dedupe_key: `fill:${orderId}:${new Date(BAR_1005_MS).toISOString()}`,
      created_at: new Date(BAR_1005_MS),
      payload: {
        orderId, symbol: FUT_SYM, side: "buy",
        filledQty: FUT_NOTIF_QTY, avgPrice: FUT_NOTIF_PRICE, status: "filled",
      },
    });
  });
});
