import { randomUUID } from "node:crypto";

import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  loadRuleSet,
  reconcileAccount,
  resetAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applyBarFill } from "./apply-bar-fill.js";
import {
  placeTestOrder,
  silentLog,
  TEST_DATABASE_URL,
  TEST_VALKEY_DB,
  TEST_VALKEY_URL,
} from "./test-support.js";

const DOMAIN = "wk-reset-race.example";
const PREFIX = "S6WR";
const STOCK_SYM = `${PREFIX}S1`;
const TRADE_DATE = "2026-11-23";
const PLACED_AT = new Date("2026-11-23T03:03:30.000Z");
const BAR_MS = Date.parse("2026-11-23T10:05:00+07:00");
const CLOCK_SKEW_MS = 10_000;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values({ symbol: STOCK_SYM, trading_date: TRADE_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "dnse" })
    .execute();
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
  await redis.flushdb();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("reset racing a fill (Review Focus 3)", () => {
  it("reset racing a fill keeps both periods reconciled", async () => {
    const userId = await createVerifiedTestUser(db, `race@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: PLACED_AT });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const orderId = await placeTestOrder(db, {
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

    const [resetResult] = await Promise.all([
      resetAccount(db, { accountId: base.id, now: new Date(BAR_MS), wallNow: new Date(Date.now() + CLOCK_SKEW_MS) }),
      applyBarFill(
        {
          db,
          redis,
          rules: (tradingDate) => loadRuleSet(db, tradingDate),
          now: () => new Date(BAR_MS),
          log: silentLog,
          channels: { tradeOrders: `test:orders:${randomUUID()}` },
        },
        {
          orderId,
          bar: { startMs: BAR_MS, open: 45_000, high: 45_100, low: 44_900, close: 45_000, volume: 1000 },
        },
      ),
    ]);

    const orderRow = await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(["cancelled", "filled", "partially_filled"]).toContain(orderRow.status);
    expect(await reconcileAccount(db, base.id)).toEqual([]);
    const newCash = await db
      .selectFrom("cash_balances")
      .select(["available", "held"])
      .where("account_id", "=", resetResult.account.id)
      .executeTakeFirstOrThrow();
    expect(newCash).toEqual({ available: 1_000_000_000, held: 0 });
  });
});
