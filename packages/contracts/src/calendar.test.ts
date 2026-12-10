import { describe, expect, it } from "vitest";

import { calendarQuerySchema, calendarSpanDays, isCalendarRangeValid } from "./calendar.js";

const MARCH_FIRST = "2030-03-01";
const MONTH_GRID_DAYS = 42;

describe("calendar contract (F-24)", () => {
  it("defaults scope to all", () => {
    expect(calendarQuerySchema.parse({ from: MARCH_FIRST, to: "2030-03-31" })).toEqual({
      from: MARCH_FIRST,
      to: "2030-03-31",
      scope: "all",
    });
  });

  it("accepts up to 62 days inclusive and refuses 63 or a reversed range", () => {
    expect(calendarSpanDays("2030-02-25", "2030-04-07")).toBe(MONTH_GRID_DAYS);
    expect(isCalendarRangeValid(MARCH_FIRST, "2030-05-01")).toBe(true);
    expect(isCalendarRangeValid(MARCH_FIRST, "2030-05-02")).toBe(false);
    expect(isCalendarRangeValid("2030-03-02", MARCH_FIRST)).toBe(false);
  });
});
