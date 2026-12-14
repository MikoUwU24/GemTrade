import { describe, expect, it } from "vitest";

import { eligibleFromMs, ReplayMarketClock, tradingDateOf } from "./index.js";

describe("market-clock", () => {
  it("computes VN trading date across UTC midnight", () => {
    expect(tradingDateOf(new Date("2026-11-23T17:30:00Z"))).toBe("2026-11-24");
  });

  it("computes tradingDateOf in America/New_York across the 2027-03-14 DST change", () => {
    // 04:30Z on 2027-03-14 is 23:30 EST on 2027-03-13 (UTC-5)
    expect(tradingDateOf(new Date("2027-03-14T04:30:00Z"), "America/New_York")).toBe("2027-03-13");
    // 03:59Z on 2027-03-15 is 23:59 EDT on 2027-03-14 (UTC-4)
    expect(tradingDateOf(new Date("2027-03-15T03:59:00Z"), "America/New_York")).toBe("2027-03-14");
    // 04:01Z on 2027-03-15 is 00:01 EDT on 2027-03-15 (UTC-4)
    expect(tradingDateOf(new Date("2027-03-15T04:01:00Z"), "America/New_York")).toBe("2027-03-15");
  });

  it("computes eligibleFromMs for LO and ATO", () => {
    const loPlaced = Date.parse("2026-11-23T03:03:30.000Z"); // 10:03:30 VN
    expect(eligibleFromMs({ placedAtMs: loPlaced, type: "LO" })).toBe(
      Date.parse("2026-11-23T03:04:00.000Z"),
    );

    const atoPlaced = Date.parse("2026-11-23T02:10:20.000Z"); // 09:10:20 VN
    expect(eligibleFromMs({ placedAtMs: atoPlaced, type: "ATO" })).toBe(
      Date.parse("2026-11-23T02:10:00.000Z"),
    );
  });

  it("ReplayMarketClock never moves backwards", () => {
    const laterMs = 2000;
    const earlierMs = 1000;
    const clock = new ReplayMarketClock(0);
    clock.advanceTo(laterMs);
    clock.advanceTo(earlierMs);
    expect(clock.now().getTime()).toBe(laterMs);
  });
});
