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

beforeAll(async () => {
  await db.deleteFrom("trading_calendar").where("date", "in", [...HOLIDAYS]).execute();
  await db
    .insertInto("trading_calendar")
    .values(HOLIDAYS.map((date) => ({ date, is_trading_day: false, source: "test" })))
    .execute();
});

afterAll(async () => {
  await db.deleteFrom("trading_calendar").where("date", "in", [...HOLIDAYS]).execute();
  await closeDb(db);
});

describe("calendar", () => {
  it("loadSettlementDate counts 20 trading days past holidays beyond 14 calendar days", async () => {
    expect(await loadSettlementDate(db, { tradeDate: "2031-01-27", days: LOCK_DAYS })).toBe("2031-03-04");
  });
});
