import { describe, expect, it } from "vitest";

import { formatLegendTime, fromChartTime, toChartTime } from "./chart-time";

const BAR_0915_VN_MS = Date.parse("2026-11-24T02:15:00Z");
const MILLISECONDS_PER_SECOND = 1000;
const BAR_0915_AS_UTC_SECONDS = Date.parse("2026-11-24T09:15:00Z") / MILLISECONDS_PER_SECOND;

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
});
