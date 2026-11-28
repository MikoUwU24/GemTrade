import { closeDb, createDb } from "@gemtrade/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadPriceLimits, loadRuleSet, loadSettlementDate, loadTradableInstrument } from "./index.js";
import { createTestInstrument, deleteTestInstruments, TEST_DATABASE_URL } from "./test-support.js";

const PREFIX = "TSRL_";
const STOCK_SYM = `${PREFIX}STK`;
const CW_SYM = `${PREFIX}CW`;
const TRADE_DATE = "2026-11-23";
const NEXT_DATE = "2026-11-24";
const HOSE_BAND_BPS = 700;
const db = createDb(TEST_DATABASE_URL);

beforeAll(async () => {
  await deleteTestInstruments(db, PREFIX);
  await db.deleteFrom("trading_calendar").where("date", "=", NEXT_DATE).execute();
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: CW_SYM, exchange: "HOSE", kind: "cw" });
});

afterAll(async () => {
  await db.deleteFrom("trading_calendar").where("date", "=", NEXT_DATE).execute();
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("rules, limits & calendar", () => {
  it("loadRuleSet returns the seeded HOSE rules", async () => {
    const rules = await loadRuleSet(db, "2027-01-18");
    expect(rules.exchanges.HOSE.bandBps).toBe(HOSE_BAND_BPS);
  });

  it("loadPriceLimits prefers reference_prices", async () => {
    await db
      .insertInto("reference_prices")
      .values({ symbol: STOCK_SYM, trading_date: TRADE_DATE, ref: 44_900, ceil: 48_050, floor: 41_750, source: "test" })
      .execute();
    const rules = await loadRuleSet(db, TRADE_DATE);
    const instrument = (await loadTradableInstrument(db, STOCK_SYM))!;
    expect(await loadPriceLimits(db, { instrument, tradingDate: TRADE_DATE, rules })).toEqual({
      ref: 44_900,
      ceil: 48_050,
      floor: 41_750,
    });
  });

  it("loadPriceLimits computes from the previous ohlcv_1d close", async () => {
    await db
      .insertInto("ohlcv_1d")
      .values({ symbol: STOCK_SYM, date: "2026-11-20", open: 44_900, high: 45_000, low: 44_800, close: 44_900, volume: 1000, source: "test" })
      .execute();
    const rules = await loadRuleSet(db, NEXT_DATE);
    const instrument = (await loadTradableInstrument(db, STOCK_SYM))!;
    expect(await loadPriceLimits(db, { instrument, tradingDate: NEXT_DATE, rules })).toEqual({
      ref: 44_900,
      ceil: 48_000,
      floor: 41_800,
    });
  });

  it("loadPriceLimits returns null for a CW without reference_prices", async () => {
    const rules = await loadRuleSet(db, TRADE_DATE);
    const instrument = (await loadTradableInstrument(db, CW_SYM))!;
    expect(await loadPriceLimits(db, { instrument, tradingDate: TRADE_DATE, rules })).toBeNull();
  });

  it("loadSettlementDate skips a non-trading weekday from trading_calendar", async () => {
    await db
      .insertInto("trading_calendar")
      .values({ date: NEXT_DATE, is_trading_day: false, source: "test" })
      .execute();
    expect(await loadSettlementDate(db, { tradeDate: TRADE_DATE, days: 2 })).toBe("2026-11-26");
  });
});
