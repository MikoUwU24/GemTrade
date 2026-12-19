import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  insertOrder,
  loadRuleSet,
  openInternationalAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MatcherDeps } from "./matcher-deps.js";
import { silentLog, TEST_DATABASE_URL, TEST_VALKEY_URL } from "./test-support.js";
import { notifyMarketDegraded, notifyUsDegraded } from "./us-degraded-notify.js";

const DOMAIN = "wk-us-degraded.example";
const PREFIX = "WKD_";
const US_SYMBOL = `${PREFIX}AAPL.US`;
const VN_SYMBOL = `${PREFIX}FPT`;
const TRADING_DATE = "2031-03-07";
const TSE_SYMBOL = `${PREFIX}TOY.T`;
const TSE_SESSION = {
  date: TRADING_DATE,
  opensAt: new Date("2031-03-07T00:00:00.000Z"),
  closesAt: new Date("2031-03-07T06:30:00.000Z"),
  breakStartsAt: new Date("2031-03-07T02:30:00.000Z"),
  breakEndsAt: new Date("2031-03-07T03:30:00.000Z"),
};
const TSE_IN_SESSION = new Date("2031-03-07T04:00:00.000Z");
const TSE_IN_BREAK = new Date("2031-03-07T03:00:00.000Z");
const TSE_LAST_OK = "2031-03-07T01:10:00.000Z";
const TSE_STATUS_KEY = "market:tse:status";
const TSE_LAST_OK_KEY = "market:tse:last_ok";
const TSE_LIMIT = 28_340;
const TSE_LOT = 100;
const SESSION = {
  date: TRADING_DATE,
  opensAt: new Date("2031-03-07T14:30:00.000Z"),
  closesAt: new Date("2031-03-07T21:00:00.000Z"),
};
const IN_SESSION = new Date("2031-03-07T16:00:00.000Z");
const AFTER_CLOSE = new Date("2031-03-07T21:30:00.000Z");
const FIRST_OUTAGE_LAST_OK = "2031-03-07T15:20:00.000Z";
const SECOND_OUTAGE_LAST_OK = "2031-03-07T15:45:00.000Z";
const INITIAL_USD = 1_000_000;
const US_LIMIT = 20_000;
const VN_LIMIT = 45_000;
const VN_QTY = 100;
const STATUS_KEY = "market:us:status";
const LAST_OK_KEY = "market:us:last_ok";
const TWO_EPISODES = 2;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const deps = {
  db,
  redis,
  rules: (date: string) => loadRuleSet(db, date),
  now: () => IN_SESSION,
  log: silentLog,
} as unknown as MatcherDeps;

async function placeUsOrder(name: string): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const account = await openInternationalAccount(db, { userId, initialCash: INITIAL_USD, now: IN_SESSION });
  await db.transaction().execute((trx) =>
    insertOrder(trx, {
      account_id: account.id, client_order_id: `${name}-us`, symbol: US_SYMBOL, market: "NASDAQ", type: "LO",
      side: "buy", qty: 1, limit_price: US_LIMIT, hold_price: US_LIMIT, held_cash_remaining: US_LIMIT,
      request_fingerprint: `${name}-us`, placed_at: IN_SESSION, eligible_from: IN_SESSION, trading_date: TRADING_DATE,
    }),
  );
  return userId;
}

async function placeTseOrder(name: string): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const account = await openInternationalAccount(db, { userId, initialCash: INITIAL_USD, now: TSE_IN_SESSION });
  await db.transaction().execute((trx) =>
    insertOrder(trx, {
      account_id: account.id, client_order_id: `${name}-tse`, symbol: TSE_SYMBOL, market: "TSE", type: "LO",
      side: "buy", qty: TSE_LOT, limit_price: TSE_LIMIT, hold_price: TSE_LIMIT, held_cash_remaining: TSE_LIMIT * TSE_LOT,
      request_fingerprint: `${name}-tse`, placed_at: TSE_IN_SESSION, eligible_from: TSE_IN_SESSION, trading_date: TRADING_DATE,
    }),
  );
  return userId;
}

async function placeVnOrder(name: string): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const account = await ensureBaseAccount(db, { userId, now: IN_SESSION });
  await db.transaction().execute((trx) =>
    insertOrder(trx, {
      account_id: account.id, client_order_id: `${name}-vn`, symbol: VN_SYMBOL, market: "HOSE", type: "LO",
      side: "buy", qty: VN_QTY, limit_price: VN_LIMIT, hold_price: VN_LIMIT, held_cash_remaining: VN_LIMIT * VN_QTY,
      request_fingerprint: `${name}-vn`, placed_at: IN_SESSION, eligible_from: IN_SESSION, trading_date: TRADING_DATE,
    }),
  );
  return userId;
}

async function degradedNotifications(userId: string) {
  return db.selectFrom("notifications").select(["type", "payload", "dedupe_key"])
    .where("user_id", "=", userId).where("type", "=", "market_degraded").orderBy("created_at").execute();
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await db.insertInto("instruments").values({
    symbol: US_SYMBOL, exchange: "NASDAQ", kind: "stock", market: "us", currency: "USD", price_scale: 2,
  }).execute();
  await db.insertInto("instruments").values({
    symbol: TSE_SYMBOL, exchange: "TSE", kind: "stock", market: "tse", currency: "JPY", price_scale: 1,
  }).execute();
  await createTestInstrument(db, { symbol: VN_SYMBOL, exchange: "HOSE", kind: "stock" });
});

beforeEach(async () => {
  await redis.del(STATUS_KEY, LAST_OK_KEY, TSE_STATUS_KEY, TSE_LAST_OK_KEY);
});

afterAll(async () => {
  await redis.del(STATUS_KEY, LAST_OK_KEY, TSE_STATUS_KEY, TSE_LAST_OK_KEY);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("notifyUsDegraded (BR-176)", () => {
  it("tells each user with a pending US order once per degraded episode, not VN-only users", async () => {
    const usUser = await placeUsOrder("us-holder");
    const vnUser = await placeVnOrder("vn-holder");
    await redis.set(STATUS_KEY, "degraded");
    await redis.set(LAST_OK_KEY, FIRST_OUTAGE_LAST_OK);

    const first = await notifyUsDegraded(deps, { now: IN_SESSION, session: SESSION });
    const repeat = await notifyUsDegraded(deps, { now: IN_SESSION, session: SESSION });

    expect(first).toBeGreaterThanOrEqual(1);
    expect(repeat).toBe(0);
    expect(await degradedNotifications(usUser)).toEqual([
      {
        type: "market_degraded",
        payload: { market: "us", tradingDate: TRADING_DATE, since: FIRST_OUTAGE_LAST_OK },
        dedupe_key: `market_degraded:us:${FIRST_OUTAGE_LAST_OK}`,
      },
    ]);
    expect(await degradedNotifications(vnUser)).toEqual([]);

    await redis.set(LAST_OK_KEY, SECOND_OUTAGE_LAST_OK);
    await notifyUsDegraded(deps, { now: IN_SESSION, session: SESSION });
    expect(await degradedNotifications(usUser)).toHaveLength(TWO_EPISODES);
  });

  it("sends nothing while the feed is healthy, after the close or on a non-trading day", async () => {
    const userId = await placeUsOrder("quiet-holder");
    await redis.set(LAST_OK_KEY, IN_SESSION.toISOString());
    expect(await notifyUsDegraded(deps, { now: IN_SESSION, session: SESSION })).toBe(0);

    await redis.set(STATUS_KEY, "degraded");
    expect(await notifyUsDegraded(deps, { now: AFTER_CLOSE, session: SESSION })).toBe(0);
    expect(await notifyUsDegraded(deps, { now: IN_SESSION, session: null })).toBe(0);
    expect(await degradedNotifications(userId)).toEqual([]);
  });
});

describe("notifyMarketDegraded for TSE (BR-176)", () => {
  it("tells only users with a pending TSE order, names the market, and stays quiet in the lunch break", async () => {
    const tseUser = await placeTseOrder("tse-holder");
    const usUser = await placeUsOrder("us-bystander");
    await redis.set(TSE_STATUS_KEY, "degraded");
    await redis.set(TSE_LAST_OK_KEY, TSE_LAST_OK);
    await redis.set(STATUS_KEY, "degraded");

    expect(await notifyMarketDegraded(deps, { market: "tse", now: TSE_IN_BREAK, session: TSE_SESSION })).toBe(0);
    expect(await notifyMarketDegraded(deps, { market: "tse", now: TSE_IN_SESSION, session: TSE_SESSION })).toBeGreaterThanOrEqual(1);
    expect(await notifyMarketDegraded(deps, { market: "tse", now: TSE_IN_SESSION, session: TSE_SESSION })).toBe(0);

    expect(await degradedNotifications(tseUser)).toEqual([
      {
        type: "market_degraded",
        payload: { market: "tse", tradingDate: TRADING_DATE, since: TSE_LAST_OK },
        dedupe_key: `market_degraded:tse:${TSE_LAST_OK}`,
      },
    ]);
    expect(await degradedNotifications(usUser)).toEqual([]);
  });
});
