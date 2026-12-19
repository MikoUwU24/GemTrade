import { describe, expect, it } from "vitest";

import { isInSession, sessionMsBetween, type SessionWindow } from "./international-session.js";
import { deriveMarketStatus, isFeedStale } from "./market-health.js";

const TEN_MINUTES_MS = 600_000;
const TWENTY_FIVE_MINUTES_MS = 1_500_000;
const THIRTY_MINUTES_MS = 1_800_000;

const TSE: SessionWindow = {
  opensAt: new Date("2031-03-03T00:00:00Z"), // 09:00 JST
  breakStartsAt: new Date("2031-03-03T02:30:00Z"), // 11:30 JST
  breakEndsAt: new Date("2031-03-03T03:30:00Z"), // 12:30 JST
  closesAt: new Date("2031-03-03T06:30:00Z"), // 15:30 JST
};

describe("international-session (BR-177, D6)", () => {
  it("RFE6: the TSE lunch break is outside the session", () => {
    expect(isInSession(TSE, new Date("2031-03-03T02:29:59Z"))).toBe(true);
    expect(isInSession(TSE, new Date("2031-03-03T02:30:00Z"))).toBe(false);
    expect(isInSession(TSE, new Date("2031-03-03T03:29:59Z"))).toBe(false);
    expect(isInSession(TSE, new Date("2031-03-03T03:30:00Z"))).toBe(true);
    expect(isInSession(TSE, new Date("2031-03-03T06:30:00Z"))).toBe(false);
    expect(isInSession(null, new Date("2031-03-03T01:00:00Z"))).toBe(false);
    expect(deriveMarketStatus({ storedStatus: "open", lastOk: new Date("2031-03-03T02:25:00Z"), session: TSE, at: new Date("2031-03-03T02:30:00Z") })).toBe("closed");
    expect(deriveMarketStatus({ storedStatus: "open", lastOk: new Date("2031-03-03T02:25:00Z"), session: TSE, at: new Date("2031-03-03T03:29:59Z") })).toBe("closed");
    expect(deriveMarketStatus({ storedStatus: "open", lastOk: new Date("2031-03-03T02:25:00Z"), session: TSE, at: new Date("2031-03-03T03:30:00Z") })).toBe("open");
  });

  it("does not count the lunch break as feed silence", () => {
    // last_ok 11:20 JST, now 12:45 JST: 10 + 15 = 25 session minutes, not 85
    const lastOk = new Date("2031-03-03T02:20:00Z");
    const afterLunch = new Date("2031-03-03T03:45:00Z");
    const staleAt = new Date("2031-03-03T03:51:00Z");
    expect(sessionMsBetween(TSE, lastOk, afterLunch)).toBe(TWENTY_FIVE_MINUTES_MS);
    expect(isFeedStale({ lastOk, session: TSE, at: afterLunch })).toBe(false);
    expect(isFeedStale({ lastOk, session: TSE, at: staleAt })).toBe(true);
    // Clamps outside [opensAt, closesAt] and returns 0 when from >= to
    expect(sessionMsBetween(TSE, afterLunch, lastOk)).toBe(0);
    expect(sessionMsBetween(TSE, new Date("2031-03-02T23:00:00Z"), new Date("2031-03-03T00:10:00Z"))).toBe(TEN_MINUTES_MS);
    expect(sessionMsBetween(TSE, new Date("2031-03-03T02:40:00Z"), new Date("2031-03-03T03:20:00Z"))).toBe(0);
  });

  it("keeps the US answer when there is no break", () => {
    const us: SessionWindow = {
      opensAt: new Date("2031-03-03T14:30:00Z"),
      closesAt: new Date("2031-03-03T21:00:00Z"),
      breakStartsAt: null,
      breakEndsAt: null,
    };
    expect(isInSession(us, new Date("2031-03-03T20:59:00Z"))).toBe(true);
    expect(sessionMsBetween(us, us.opensAt, new Date("2031-03-03T15:00:00Z"))).toBe(THIRTY_MINUTES_MS);
  });
});
