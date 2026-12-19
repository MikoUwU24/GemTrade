import { closeDb, createDb } from "@gemtrade/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadMarketSessionWindow, loadSettlementDate } from "./index.js";
import { TEST_DATABASE_URL } from "./test-support.js";

const db = createDb(TEST_DATABASE_URL);
const HOLIDAYS = [
  "2031-01-29",
  "2031-01-30",
  "2031-01-31",
  "2031-02-03",
  "2031-02-04",
  "2031-02-20",
] as const;
const LOCK_DAYS = 20;

const US_NON_TRADING_ON_VN_TRADING_DAY = "2031-01-28";
const TSE_BREAK_DATE = "2031-03-03";
const TEST_DATES = [...HOLIDAYS, US_NON_TRADING_ON_VN_TRADING_DAY, TSE_BREAK_DATE];

beforeAll(async () => {
  await db
    .deleteFrom("trading_calendar")
    .where("date", "in", TEST_DATES)
    .execute();
  await db
    .insertInto("trading_calendar")
    .values([
      ...HOLIDAYS.map((date) => ({ market: "vn", date, is_trading_day: false, source: "test" })),
      { market: "us", date: US_NON_TRADING_ON_VN_TRADING_DAY, is_trading_day: false, source: "test" },
      { market: "us", date: HOLIDAYS[0], is_trading_day: true, source: "test" },
    ])
    .execute();
});

afterAll(async () => {
  await db
    .deleteFrom("trading_calendar")
    .where("date", "in", TEST_DATES)
    .execute();
  await closeDb(db);
});

describe("calendar", () => {
  it("loadSettlementDate counts 20 trading days past holidays beyond 14 calendar days", async () => {
    expect(await loadSettlementDate(db, { tradeDate: "2031-01-27", days: LOCK_DAYS })).toBe("2031-03-04");
  });

  it("ignores us rows on VN trading days and keeps VN holidays non-trading when a us row is open", async () => {
    // 2031-01-28 is a VN trading day even though US has is_trading_day = false on that date.
    expect(await loadSettlementDate(db, { tradeDate: "2031-01-27", days: 1 })).toBe(US_NON_TRADING_ON_VN_TRADING_DAY);
    // 2031-01-29..31 are VN holidays even though US has is_trading_day = true on 2031-01-29.
    expect(await loadSettlementDate(db, { tradeDate: "2031-01-27", days: 2 })).toBe("2031-02-05");
  });

  it("loadSettlementDate with market='us' skips US holidays and ignores VN holidays", async () => {
    // 2031-01-28 is a US holiday; 2031-01-29 is a VN holiday but US trading day.
    expect(await loadSettlementDate(db, { tradeDate: "2031-01-27", days: 1, market: "us" })).toBe("2031-01-29");
  });

  it("loadMarketSessionWindow returns opensAt/closesAt on trading days and null on holidays", async () => {
    const earlyOpen = new Date("2031-01-29T14:30:00.000Z");
    const earlyClose = new Date("2031-01-29T18:00:00.000Z");
    await db
      .updateTable("trading_calendar")
      .set({ opens_at: earlyOpen, closes_at: earlyClose })
      .where("market", "=", "us")
      .where("date", "=", HOLIDAYS[0])
      .execute();

    expect(await loadMarketSessionWindow(db, { market: "us", tradingDate: HOLIDAYS[0] })).toEqual({
      date: HOLIDAYS[0],
      opensAt: earlyOpen,
      closesAt: earlyClose,
      breakStartsAt: null,
      breakEndsAt: null,
    });
    expect(await loadMarketSessionWindow(db, { market: "us", tradingDate: US_NON_TRADING_ON_VN_TRADING_DAY })).toBeNull();
  });
});

describe("calendar intraday break (BR-177)", () => {
  it("loadMarketSessionWindow returns breakStartsAt/breakEndsAt for a TSE row with a lunch break", async () => {
    const opensAt = new Date("2031-03-03T00:00:00.000Z");
    const breakStartsAt = new Date("2031-03-03T02:30:00.000Z");
    const breakEndsAt = new Date("2031-03-03T03:30:00.000Z");
    const closesAt = new Date("2031-03-03T06:30:00.000Z");
    await db
      .insertInto("trading_calendar")
      .values({
        market: "tse",
        date: TSE_BREAK_DATE,
        is_trading_day: true,
        opens_at: opensAt,
        break_starts_at: breakStartsAt,
        break_ends_at: breakEndsAt,
        closes_at: closesAt,
        source: "test",
      })
      .execute();

    expect(await loadMarketSessionWindow(db, { market: "tse", tradingDate: TSE_BREAK_DATE })).toEqual({
      date: TSE_BREAK_DATE,
      opensAt,
      closesAt,
      breakStartsAt,
      breakEndsAt,
    });
  });
});
