import { describe, expect, it } from "vitest";

import { eligibleFromMs, ReplayMarketClock, tradingDateOf } from "./index.js";

describe("market-clock", () => {
  it("computes VN trading date across UTC midnight", () => {
    expect(tradingDateOf(new Date("2026-11-23T17:30:00Z"))).toBe("2026-11-24");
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
