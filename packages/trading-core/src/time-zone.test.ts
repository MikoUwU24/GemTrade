import { describe, expect, it } from "vitest";

import {
  wallClockUtcMs,
  zonedDateString,
  zonedDateTimeParts,
  zonedLocalToUtcMs,
  zonedMidnightMs,
  zonedWallTimeToUtcMs,
} from "./time-zone.js";

const NY = "America/New_York";

describe("time-zone helpers", () => {
  it("rejects the missing New York hour during spring forward without changing Vietnam times", () => {
    const missingTime = "2027-03-14T02:30";
    expect(zonedLocalToUtcMs(missingTime, NY)).toBeNaN();
    expect(zonedWallTimeToUtcMs({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, NY)).toBeNaN();
    expect(zonedLocalToUtcMs(missingTime, "Asia/Ho_Chi_Minh")).toBe(Date.parse("2027-03-13T19:30:00Z"));
  });

  it("uses the earlier occurrence of a repeated New York hour and switches offset after it", () => {
    expect(zonedLocalToUtcMs("2027-11-07T01:30", NY)).toBe(Date.parse("2027-11-07T05:30:00Z"));
    expect(zonedLocalToUtcMs("2027-11-07T02:30", NY)).toBe(Date.parse("2027-11-07T07:30:00Z"));
  });

  it("extracts wall-clock parts and date strings across America/New_York DST", () => {
    const standardTimeMs = Date.parse("2027-03-14T06:59:00Z"); // 01:59 EST (UTC-5)
    const daylightTimeMs = Date.parse("2027-03-14T07:01:00Z"); // 03:01 EDT (UTC-4)
    expect(zonedDateTimeParts(standardTimeMs, NY)).toEqual({
      year: "2027",
      month: "03",
      day: "14",
      hour: "01",
      minute: "59",
      second: "00",
    });
    expect(zonedDateTimeParts(daylightTimeMs, NY)).toEqual({
      year: "2027",
      month: "03",
      day: "14",
      hour: "03",
      minute: "01",
      second: "00",
    });
    expect(zonedDateString(Date.parse("2027-03-15T03:59:00Z"), NY)).toBe("2027-03-14");
    expect(zonedDateString(Date.parse("2027-03-15T04:01:00Z"), NY)).toBe("2027-03-15");
    expect(wallClockUtcMs(standardTimeMs, NY)).toBe(Date.parse("2027-03-14T01:59:00Z"));
    expect(wallClockUtcMs(daylightTimeMs, NY)).toBe(Date.parse("2027-03-14T03:01:00Z"));
  });

  it("converts wall-clock dates and times to UTC across DST and rejects invalid strings", () => {
    expect(zonedMidnightMs("2027-03-14", NY)).toBe(Date.parse("2027-03-14T05:00:00Z"));
    expect(zonedMidnightMs("2027-03-15", NY)).toBe(Date.parse("2027-03-15T04:00:00Z"));
    expect(zonedLocalToUtcMs("2027-03-14T01:59:10", NY)).toBe(Date.parse("2027-03-14T06:59:10Z"));
    expect(zonedLocalToUtcMs("2027-03-14T03:01", NY)).toBe(Date.parse("2027-03-14T07:01:00Z"));
    expect(zonedWallTimeToUtcMs({ year: 2027, month: 3, day: 14, hour: 3, minute: 1 }, NY)).toBe(
      Date.parse("2027-03-14T07:01:00Z"),
    );
    expect(Number.isNaN(zonedLocalToUtcMs("bad-date", NY))).toBe(true);
    expect(Number.isNaN(zonedLocalToUtcMs("2027-02-30", NY))).toBe(true);
    expect(Number.isNaN(zonedLocalToUtcMs("2030-99-99T08:30", NY))).toBe(true);
    expect(Number.isNaN(zonedLocalToUtcMs("2027-03-14T25:00", NY))).toBe(true);
  });
});
