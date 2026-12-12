import { closeDb, createDb } from "@gemtrade/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadSettlementDate } from "./index.js";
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

beforeAll(async () => {
  await db
    .deleteFrom("trading_calendar")
    .where("date", "in", [...HOLIDAYS, US_NON_TRADING_ON_VN_TRADING_DAY])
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
    .where("date", "in", [...HOLIDAYS, US_NON_TRADING_ON_VN_TRADING_DAY])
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
});
