import { randomUUID } from "node:crypto";

import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  loadRuleSet,
  reconcileAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { expireOpenOrders, expireStaleOrders } from "./expiry.js";
import { runMatcher } from "./matcher.js";
import { placeTestOrder, silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL, waitForSubscriber, waitUntil } from "./test-support.js";

const DOMAIN = "wk-expiry.example";
const PREFIX = "WKE_";
const HOSE_SYM = `${PREFIX}HOSE`;
const HNX_SYM = `${PREFIX}HNX`;
const TRADE_DATE = "2026-11-23";
const PLACED_AT = new Date("2026-11-23T03:00:00.000Z");
const DRAIN_WAIT_MS = 200;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: HOSE_SYM, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: HNX_SYM, exchange: "HNX", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: HOSE_SYM, trading_date: TRADE_DATE, ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" },
      { symbol: HNX_SYM, trading_date: TRADE_DATE, ref: 20_000, ceil: 22_000, floor: 18_000, source: "test" },
    ])
    .execute();
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("expiry on session CLOSED", () => {
  it("CLOSED for HOSE expires today's open HOSE orders after the grace and leaves HNX open", async () => {
    const userId = await createVerifiedTestUser(db, `e1@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const hoseId = await placeTestOrder(db, {
      accountId, symbol: HOSE_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });
    const hnxId = await placeTestOrder(db, {
      accountId, symbol: HNX_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 20_000,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    const sysSessionChannel = `test:sys:${randomUUID()}`;
    const controller = new AbortController();
    const run = runMatcher(
      {
        db, redis, subscriber: sub, rules: (d) => loadRuleSet(db, d),
        now: () => PLACED_AT, marketClockMode: "live", log: silentLog,
        stream: `test:bars:${randomUUID()}`, group: `g-${randomUUID()}`, consumer: "c1", blockMs: 50, graceMs: 0,
        channels: { tradeOrders: `test:to:${randomUUID()}`, sysSession: sysSessionChannel },
      },
      controller.signal,
    );

    await waitForSubscriber(redis, sysSessionChannel);
    await redis.publish(sysSessionChannel, JSON.stringify({ v: 1, kind: "session", market: "HOSE", phase: "CLOSED", ts: Date.parse("2026-11-23T15:00:00+07:00") }));
    await waitUntil(async () => {
      const order = await db.selectFrom("orders").select("status").where("id", "=", hoseId).executeTakeFirstOrThrow();
      return order.status === "expired";
    }, "the HOSE order to expire on CLOSED");
    // The HNX order must stay open: give the worker a moment to (wrongly) expire it too.
    await new Promise((r) => setTimeout(r, DRAIN_WAIT_MS));
    controller.abort();
    await run;

    const hoseOrder = await db.selectFrom("orders").select("status").where("id", "=", hoseId).executeTakeFirstOrThrow();
    const hnxOrder = await db.selectFrom("orders").select("status").where("id", "=", hnxId).executeTakeFirstOrThrow();
    expect(hoseOrder.status).toBe("expired");
    expect(hnxOrder.status).toBe("open");
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("expiry on start-up", () => {

  it("live start-up expires orders from earlier trading dates", async () => {
    const userId = await createVerifiedTestUser(db, `e2@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const oldOrderId = await placeTestOrder(db, {
      accountId, symbol: HOSE_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500,
      placedAt: PLACED_AT, tradingDate: TRADE_DATE, rules,
    });

    const expiredCount = await expireStaleOrders(
      { db, redis, rules: (d) => loadRuleSet(db, d), now: () => new Date("2026-11-24T02:00:00.000Z"), log: silentLog, channels: { tradeOrders: "t" } },
      "2026-11-24",
    );
    expect(expiredCount).toBe(1);
    const ord = await db.selectFrom("orders").select("status").where("id", "=", oldOrderId).executeTakeFirstOrThrow();
    expect(ord.status).toBe("expired");
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

const ATO_PLACED_AT = new Date(Date.parse("2026-11-23T09:10:00+07:00"));

async function startMatcher(input: { readonly stream: string; readonly sysSessionChannel: string }) {
  const group = `g-${randomUUID()}`;
  await redis.xgroup("CREATE", input.stream, group, "0", "MKSTREAM");
  const controller = new AbortController();
  const run = runMatcher(
    {
      db, redis, subscriber: sub, rules: (d) => loadRuleSet(db, d),
      now: () => ATO_PLACED_AT, marketClockMode: "live", log: silentLog,
      stream: input.stream, group, consumer: "c1", blockMs: 50, graceMs: 0, auctionSettleMs: 0,
      channels: { tradeOrders: `test:to:${randomUUID()}`, sysSession: input.sysSessionChannel },
    },
    controller.signal,
  );
  return { stop: async () => { controller.abort(); await run; } };
}

async function orderState(orderId: string) {
  const order = await db.selectFrom("orders").select(["status", "filled_qty", "held_cash_remaining"]).where("id", "=", orderId).executeTakeFirstOrThrow();
  const fillCount = await db.selectFrom("fills").select("id").where("order_id", "=", orderId).execute();
  return { ...order, fills: fillCount.length };
}

describe("ATO lifetime (review I8)", () => {
  it("an unfilled ATO order expires on the first bar after the 09:15 auction bar and never fills on it", async () => {
    const userId = await createVerifiedTestUser(db, `e3@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: ATO_PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const atoId = await placeTestOrder(db, {
      accountId, symbol: HOSE_SYM, side: "buy", type: "ATO", quantity: 100, limitPrice: null,
      placedAt: ATO_PLACED_AT, tradingDate: TRADE_DATE, rules, phase: "ATO",
    });

    const stream = `test:bars:${randomUUID()}`;
    // 09:16 VN bar, volume 50,000: an LO or MKT would fill on it.
    const firstContinuousBar = "[1795400160000,44900,45000,44800,44950,50000]";
    await redis.xadd(stream, "*", "v", "1", "sym", HOSE_SYM, "b", firstContinuousBar, "closed", "true");
    const matcher = await startMatcher({ stream, sysSessionChannel: `test:sys:${randomUUID()}` });
    await waitUntil(async () => (await orderState(atoId)).status === "expired", "the ATO order to expire");
    await matcher.stop();

    expect(await orderState(atoId)).toEqual({ status: "expired", filled_qty: 0, held_cash_remaining: 0, fills: 0 });
    const cash = await db.selectFrom("cash_balances").select("held").where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(cash.held).toBe(0);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("session CONT for HOSE expires unfilled HOSE ATO orders once the auction bar has settled; LO orders stay open", async () => {
    const userId = await createVerifiedTestUser(db, `e4@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: ATO_PLACED_AT })).id;
    const rules = await loadRuleSet(db, TRADE_DATE);
    const atoId = await placeTestOrder(db, {
      accountId, symbol: HOSE_SYM, side: "buy", type: "ATO", quantity: 100, limitPrice: null,
      placedAt: ATO_PLACED_AT, tradingDate: TRADE_DATE, rules, phase: "ATO",
    });
    const loId = await placeTestOrder(db, {
      accountId, symbol: HOSE_SYM, side: "buy", type: "LO", quantity: 100, limitPrice: 44_500,
      placedAt: ATO_PLACED_AT, tradingDate: TRADE_DATE, rules, phase: "ATO",
    });

    const sysSessionChannel = `test:sys:${randomUUID()}`;
    const matcher = await startMatcher({ stream: `test:bars:${randomUUID()}`, sysSessionChannel });
    await waitForSubscriber(redis, sysSessionChannel);
    await redis.publish(sysSessionChannel, JSON.stringify({ v: 1, kind: "session", market: "HOSE", phase: "CONT", ts: Date.parse("2026-11-23T09:15:00+07:00") }));
    await waitUntil(async () => (await orderState(atoId)).status === "expired", "the ATO order to expire on CONT");
    await matcher.stop();

    expect((await orderState(atoId)).status).toBe("expired");
    expect((await orderState(loId)).status).toBe("open");
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

void expireOpenOrders;
