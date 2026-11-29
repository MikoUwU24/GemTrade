import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { buildRuleSet, type RuleSet, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ensurePersonalAccounts,
  insertOrder,
  listOpenOrderIdsOnInactiveInstruments,
  lockAccount,
  postJournal,
  reconcileAccount,
} from "./index.js";
import {
  createTestInstrument,
  createTestWarrant,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";
import { settleMaturedWarrants } from "./warrant-expiry.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = resolve(HERE, "../../contracts/market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));

const DOMAIN = "ts-cw.example";
const PREFIX = "S6W";
const UNDERLYING = `${PREFIX}U`;
const UNDERLYING_NO_BARS = `${PREFIX}U2`;
const CW1 = `${PREFIX}CW1`;
const CW2 = `${PREFIX}CW2`;
const CW3 = `${PREFIX}CW3`;
const DELISTED_SYM = `${PREFIX}DEL`;
const MATURITY = "2030-01-14";
const LTD = "2030-01-10";
const NOW = new Date("2030-01-14T03:00:00.000Z");
const INITIAL_CASH = 1_000_000_000;
const EXERCISE_ITM = 40_000;
const EXERCISE_OTM = 46_000;
const QTY_800 = 800;
const QTY_200 = 200;
const EXPECTED_NET_PAYOUT = 1_248_750;
const EXPECTED_SETTLE_PX = 45_000;
const CLOSES_DATES = ["2030-01-07", "2030-01-08", "2030-01-09", "2030-01-10", "2030-01-11"] as const;
const STEP_500 = 500;
const BASE_ADJ_CLOSE = 44_000;
const BASE_RAW_CLOSE = 48_000;
const CLOSES_ADJ = CLOSES_DATES.map((_, index) => BASE_ADJ_CLOSE + index * STEP_500);
const CLOSES_RAW = CLOSES_DATES.map((_, index) => BASE_RAW_CLOSE + index * STEP_500);
const EXPECTED_RAW_SETTLE = 49_000;
const UNDERLYING_LATE = `${PREFIX}U3`;
const CW_LATE = `${PREFIX}CW5`;
const POST_MATURITY_CLOSE = 60_000;
const POST_MATURITY_DATES = [MATURITY, "2030-01-15"] as const;
const LATE_RUN_DATE = "2030-01-16";
const CW_HELD = `${PREFIX}CW6`;
const QTY_HELD = 300;

const db = createDb(TEST_DATABASE_URL);
const rules = async (tradingDate: string): Promise<RuleSet> => buildRuleSet(seed, tradingDate);

async function seedWarrantHolding(accountId: string, symbol: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    await postJournal(trx, {
      accountId,
      kind: "order_fill",
      refType: "account",
      refId: accountId,
      tradingDate: "2030-01-07",
      occurredAt: NOW,
      idempotencyKey: `cw-seed-${accountId}-${symbol}`,
      postings: [
        { accountId, bucket: "sec.available", unit: symbol, amount: QTY_800, availableOn: null },
        { accountId, bucket: "sec.pending", unit: symbol, amount: QTY_200, availableOn: MATURITY },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: symbol, amount: -(QTY_800 + QTY_200), availableOn: null },
      ],
    });
  });
}

async function cashDelta(accountId: string): Promise<number> {
  const row = await db.selectFrom("cash_balances").select("available").where("account_id", "=", accountId).executeTakeFirstOrThrow();
  return row.available - INITIAL_CASH;
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: UNDERLYING, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: UNDERLYING_NO_BARS, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: DELISTED_SYM, exchange: "HOSE", kind: "stock" });
  await db.updateTable("instruments").set({ status: "delisted" }).where("symbol", "=", DELISTED_SYM).execute();

  for (let index = 0; index < CLOSES_DATES.length; index += 1) {
    const date = CLOSES_DATES[index]!;
    const close = CLOSES_ADJ[index]!;
    await db
      .insertInto("ohlcv_1d")
      .values({ symbol: UNDERLYING, date, open: close, high: close, low: close, close, volume: 1000, source: "dnse" })
      .execute();
  }
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("warrant-expiry settlement", () => {
  it("settles on maturity date with payout 1,250,000 minus tax 1,250 and closes position (BR-49)", async () => {
    await createTestWarrant(db, { symbol: CW1, underlying: UNDERLYING, exercisePrice: EXERCISE_ITM, conversionRatio: "4.0000", maturityDate: MATURITY, lastTradingDate: LTD });
    const userId = await createVerifiedTestUser(db, `w1@${DOMAIN}`);
    const accountId = (await ensurePersonalAccounts(db, { userId, now: NOW })).base.id;
    await seedWarrantHolding(accountId, CW1);

    expect(await settleMaturedWarrants(db, { tradingDate: "2030-01-13", now: NOW, rules })).toEqual({
      warrantsSettled: 0,
      journalsPosted: 0,
      missingPrices: [],
    });
    expect(await settleMaturedWarrants(db, { tradingDate: MATURITY, now: NOW, rules })).toEqual({
      warrantsSettled: 1,
      journalsPosted: 1,
      missingPrices: [],
    });
    expect(await cashDelta(accountId)).toBe(EXPECTED_NET_PAYOUT);
    const pos = await db.selectFrom("positions").select(["qty_available", "qty_held", "qty_pending"]).where("account_id", "=", accountId).where("symbol", "=", CW1).executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_available: 0, qty_held: 0, qty_pending: 0 });
    const settleRow = await db.selectFrom("instrument_settlements").select(["settlement_price", "closes_source", "settled_on"]).where("symbol", "=", CW1).executeTakeFirstOrThrow();
    expect(settleRow).toEqual({ settlement_price: EXPECTED_SETTLE_PX, closes_source: "ohlcv_1d", settled_on: MATURITY });
    const inst = await db.selectFrom("instruments").select("status").where("symbol", "=", CW1).executeTakeFirstOrThrow();
    expect(inst.status).toBe("expired");
    expect(await settleMaturedWarrants(db, { tradingDate: "2030-01-15", now: NOW, rules })).toMatchObject({ journalsPosted: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

async function insertAdjustedClose(input: { readonly symbol: string; readonly date: string; readonly close: number }) {
  const { symbol, date, close } = input;
  await db
    .insertInto("ohlcv_1d")
    .values({ symbol, date, open: close, high: close, low: close, close, volume: 1000, source: "dnse" })
    .execute();
}

describe("warrant-expiry run after maturity", () => {
  it("a late run settles on the 5 closes before maturity, ignoring closes on and after it (BR-49, Ruling 4)", async () => {
    await createTestInstrument(db, { symbol: UNDERLYING_LATE, exchange: "HOSE", kind: "stock" });
    for (const [index, date] of CLOSES_DATES.entries()) {
      await insertAdjustedClose({ symbol: UNDERLYING_LATE, date, close: CLOSES_ADJ[index]! });
    }
    for (const date of POST_MATURITY_DATES) {
      await insertAdjustedClose({ symbol: UNDERLYING_LATE, date, close: POST_MATURITY_CLOSE });
    }
    await createTestWarrant(db, { symbol: CW_LATE, underlying: UNDERLYING_LATE, exercisePrice: EXERCISE_ITM, conversionRatio: "4.0000", maturityDate: MATURITY, lastTradingDate: LTD });
    const userId = await createVerifiedTestUser(db, `w4@${DOMAIN}`);
    const accountId = (await ensurePersonalAccounts(db, { userId, now: NOW })).base.id;
    await seedWarrantHolding(accountId, CW_LATE);

    await settleMaturedWarrants(db, { tradingDate: LATE_RUN_DATE, now: NOW, rules });

    const settleRow = await db.selectFrom("instrument_settlements").select(["settlement_price", "settled_on"]).where("symbol", "=", CW_LATE).executeTakeFirstOrThrow();
    expect(settleRow).toEqual({ settlement_price: EXPECTED_SETTLE_PX, settled_on: LATE_RUN_DATE });
    expect(await cashDelta(accountId)).toBe(EXPECTED_NET_PAYOUT);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

async function seedHeldSellOrder(accountId: string, symbol: string): Promise<string> {
  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    await postJournal(trx, {
      accountId,
      kind: "order_fill",
      refType: "account",
      refId: accountId,
      tradingDate: "2030-01-07",
      occurredAt: NOW,
      idempotencyKey: `cw-held-seed-${accountId}-${symbol}`,
      postings: [
        { accountId, bucket: "sec.held", unit: symbol, amount: QTY_HELD, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: symbol, amount: -QTY_HELD, availableOn: null },
      ],
    });
    const order = await insertOrder(trx, { account_id: accountId, client_order_id: `cw-held-${symbol}`, symbol, market: "HOSE", side: "sell", type: "LO", qty: QTY_HELD, limit_price: 1_000, hold_price: null, held_cash_remaining: 0, request_fingerprint: "fh", placed_at: NOW, eligible_from: NOW, trading_date: LTD });
    return order.id;
  });
}

describe("warrant-expiry with an open sell order", () => {
  it("expires the open sell order on the CW and pays its held shares (BR-49)", async () => {
    await createTestWarrant(db, { symbol: CW_HELD, underlying: UNDERLYING, exercisePrice: EXERCISE_ITM, conversionRatio: "4.0000", maturityDate: MATURITY, lastTradingDate: LTD });
    const userId = await createVerifiedTestUser(db, `w5@${DOMAIN}`);
    const accountId = (await ensurePersonalAccounts(db, { userId, now: NOW })).base.id;
    await seedWarrantHolding(accountId, CW_HELD);
    const orderId = await seedHeldSellOrder(accountId, CW_HELD);

    await settleMaturedWarrants(db, { tradingDate: MATURITY, now: NOW, rules });

    const order = await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(order.status).toBe("expired");
    const pos = await db.selectFrom("positions").select(["qty_available", "qty_held", "qty_pending"]).where("account_id", "=", accountId).where("symbol", "=", CW_HELD).executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_available: 0, qty_held: 0, qty_pending: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("warrant-expiry missing prices, OTM & delisted", () => {
  it("reports CW with fewer than 5 closes, settles OTM with 0 payout, and prefers ohlcv_1d_raw", async () => {
    await createTestWarrant(db, { symbol: CW2, underlying: UNDERLYING_NO_BARS, exercisePrice: EXERCISE_ITM, conversionRatio: "4.0000", maturityDate: MATURITY, lastTradingDate: LTD });
    await createTestWarrant(db, { symbol: CW3, underlying: UNDERLYING, exercisePrice: EXERCISE_OTM, conversionRatio: "4.0000", maturityDate: MATURITY, lastTradingDate: LTD });
    const userId = await createVerifiedTestUser(db, `w2@${DOMAIN}`);
    const accountId = (await ensurePersonalAccounts(db, { userId, now: NOW })).base.id;
    await seedWarrantHolding(accountId, CW3);

    const res = await settleMaturedWarrants(db, { tradingDate: MATURITY, now: NOW, rules });
    expect(res.missingPrices).toEqual([CW2]);
    expect(res.warrantsSettled).toBe(1);
    expect(await cashDelta(accountId)).toBe(0);
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    for (let index = 0; index < CLOSES_DATES.length; index += 1) {
      const close = CLOSES_RAW[index]!;
      await db
        .insertInto("ohlcv_1d_raw")
        .values({ symbol: UNDERLYING, date: CLOSES_DATES[index]!, open: close, high: close, low: close, close, volume: 1000, source: "dnse" })
        .execute();
    }
    const cwRaw = `${PREFIX}CW4`;
    await createTestWarrant(db, { symbol: cwRaw, underlying: UNDERLYING, exercisePrice: EXERCISE_ITM, conversionRatio: "4.0000", maturityDate: MATURITY, lastTradingDate: LTD });
    await settleMaturedWarrants(db, { tradingDate: MATURITY, now: NOW, rules });
    const rawRow = await db.selectFrom("instrument_settlements").select(["settlement_price", "closes_source"]).where("symbol", "=", cwRaw).executeTakeFirstOrThrow();
    expect(rawRow).toEqual({ settlement_price: EXPECTED_RAW_SETTLE, closes_source: "ohlcv_1d_raw" });
  });

  it("listOpenOrderIdsOnInactiveInstruments returns open orders of delisted instruments only", async () => {
    const userId = await createVerifiedTestUser(db, `w3@${DOMAIN}`);
    const accountId = (await ensurePersonalAccounts(db, { userId, now: NOW })).base.id;
    const [listedOrder, delistedOrder] = await db.transaction().execute(async (trx) => {
      await lockAccount(trx, accountId);
      const o1 = await insertOrder(trx, { account_id: accountId, client_order_id: "cw-listed", symbol: UNDERLYING, market: "HOSE", side: "sell", type: "LO", qty: 100, limit_price: 45_000, hold_price: null, held_cash_remaining: 0, request_fingerprint: "f1", placed_at: NOW, eligible_from: NOW, trading_date: MATURITY });
      const o2 = await insertOrder(trx, { account_id: accountId, client_order_id: "cw-delisted", symbol: DELISTED_SYM, market: "HOSE", side: "sell", type: "LO", qty: 100, limit_price: 45_000, hold_price: null, held_cash_remaining: 0, request_fingerprint: "f2", placed_at: NOW, eligible_from: NOW, trading_date: MATURITY });
      return [o1, o2];
    });
    const inactiveIds = await listOpenOrderIdsOnInactiveInstruments(db);
    expect(inactiveIds).toContain(delistedOrder.id);
    expect(inactiveIds).not.toContain(listedOrder.id);
  });
});
