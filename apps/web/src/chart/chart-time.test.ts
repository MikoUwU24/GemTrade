import { describe, expect, it } from "vitest";

import { candleTimeMillis, formatLegendTime, fromChartTime, toChartTime, vnDateOfCandle } from "./chart-time";

const BAR_0915_VN_MS = Date.parse("2026-11-24T02:15:00Z");
const MILLISECONDS_PER_SECOND = 1000;
const BAR_0915_AS_UTC_SECONDS = Date.parse("2026-11-24T09:15:00Z") / MILLISECONDS_PER_SECOND;
const NY_TIME_ZONE = "America/New_York";

describe("chart time (N-I1)", () => {
  it("shows an intraday bar at its VN wall-clock time (09:15, not 02:15)", () => {
    expect(toChartTime(String(BAR_0915_VN_MS))).toBe(BAR_0915_AS_UTC_SECONDS);
  });

  it("round-trips intraday and daily keys", () => {
    expect(fromChartTime(toChartTime(String(BAR_0915_VN_MS)))).toBe(String(BAR_0915_VN_MS));
    expect(fromChartTime(toChartTime("2026-11-24"))).toBe("2026-11-24");
  });

  it("labels an intraday legend time as VN dd/MM HH:mm, not raw epoch ms", () => {
    expect(formatLegendTime(String(BAR_0915_VN_MS))).toBe("24/11 09:15");
    expect(formatLegendTime(String(Date.parse("2026-11-30T17:05:00Z")))).toBe("01/12 00:05");
  });

  it("keeps the daily legend date unchanged", () => {
    expect(formatLegendTime("2026-11-24")).toBe("2026-11-24");
  });

  it("handles America/New_York across the 2027-03-14 DST change", () => {
    const standardTimeMs = Date.parse("2027-03-14T06:59:00Z"); // 01:59 EST (UTC-5)
    const daylightTimeMs = Date.parse("2027-03-14T07:01:00Z"); // 03:01 EDT (UTC-4)
    expect(toChartTime(String(standardTimeMs), NY_TIME_ZONE)).toBe(Date.parse("2027-03-14T01:59:00Z") / MILLISECONDS_PER_SECOND);
    expect(toChartTime(String(daylightTimeMs), NY_TIME_ZONE)).toBe(Date.parse("2027-03-14T03:01:00Z") / MILLISECONDS_PER_SECOND);
    expect(fromChartTime(toChartTime(String(standardTimeMs), NY_TIME_ZONE), NY_TIME_ZONE)).toBe(String(standardTimeMs));
    expect(fromChartTime(toChartTime(String(daylightTimeMs), NY_TIME_ZONE), NY_TIME_ZONE)).toBe(String(daylightTimeMs));
    expect(formatLegendTime(String(standardTimeMs), NY_TIME_ZONE)).toBe("14/03 01:59");
    expect(formatLegendTime(String(daylightTimeMs), NY_TIME_ZONE)).toBe("14/03 03:01");
    expect(candleTimeMillis("2027-03-14", NY_TIME_ZONE)).toBe(Date.parse("2027-03-14T05:00:00Z"));
    expect(candleTimeMillis("2027-03-15", NY_TIME_ZONE)).toBe(Date.parse("2027-03-15T04:00:00Z"));
    expect(vnDateOfCandle(String(Date.parse("2027-03-15T03:59:00Z")), NY_TIME_ZONE)).toBe("2027-03-14");
    expect(vnDateOfCandle(String(Date.parse("2027-03-15T04:01:00Z")), NY_TIME_ZONE)).toBe("2027-03-15");
  });
});
