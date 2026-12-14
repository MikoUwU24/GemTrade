import { describe, expect, it } from "vitest";

import { deriveMarketStatus, isFeedStale, US_DEGRADED_AFTER_MS } from "./market-health.js";

const OPENS_AT = new Date("2030-01-02T14:30:00.000Z");
const CLOSES_AT = new Date("2030-01-02T21:00:00.000Z");
const SESSION = { opensAt: OPENS_AT, closesAt: CLOSES_AT };
const ONE_MS = 1;
const ONE_MINUTE_MS = 60_000;
const THIRTY_MINUTES_MS = 1_800_000;
const TWO_MINUTES_MS = 120_000;
const TEN_MINUTES_MS = 600_000;
const NINETY_MINUTES_MS = 5_400_000;
const TWO_HOURS_MS = 7_200_000;
const at = (offsetMs: number, base: Date = OPENS_AT) => new Date(base.getTime() + offsetMs);

describe("isFeedStale (BR-176)", () => {
  it("is 30 minutes of silence in session, counted from the open when last_ok is older or missing", () => {
    expect(US_DEGRADED_AFTER_MS).toBe(THIRTY_MINUTES_MS);
    expect(isFeedStale({ lastOk: null, session: SESSION, at: at(US_DEGRADED_AFTER_MS - ONE_MS) })).toBe(false);
    expect(isFeedStale({ lastOk: null, session: SESSION, at: at(US_DEGRADED_AFTER_MS) })).toBe(true);
    const yesterday = new Date("2030-01-01T20:59:00.000Z");
    expect(isFeedStale({ lastOk: yesterday, session: SESSION, at: at(US_DEGRADED_AFTER_MS - ONE_MS) })).toBe(false);
    expect(isFeedStale({ lastOk: yesterday, session: SESSION, at: at(US_DEGRADED_AFTER_MS) })).toBe(true);
  });

  it("counts from last_ok inside the session", () => {
    const lastOk = at(NINETY_MINUTES_MS);
    expect(isFeedStale({ lastOk, session: SESSION, at: at(US_DEGRADED_AFTER_MS - ONE_MS, lastOk) })).toBe(false);
    expect(isFeedStale({ lastOk, session: SESSION, at: at(US_DEGRADED_AFTER_MS, lastOk) })).toBe(true);
  });

  it("is frozen at the close: a feed dead since 15:20 ET stays stale after the close, a post-close poll clears it", () => {
    const deadAt = at(-(US_DEGRADED_AFTER_MS + TEN_MINUTES_MS), CLOSES_AT);
    const evening = at(TWO_HOURS_MS, CLOSES_AT);
    expect(isFeedStale({ lastOk: deadAt, session: SESSION, at: evening })).toBe(true);
    const fineAtClose = at(-(US_DEGRADED_AFTER_MS - ONE_MS), CLOSES_AT);
    expect(isFeedStale({ lastOk: fineAtClose, session: SESSION, at: evening })).toBe(false);
    expect(isFeedStale({ lastOk: at(ONE_MINUTE_MS, CLOSES_AT), session: SESSION, at: evening })).toBe(false);
  });
});

describe("deriveMarketStatus (I3: no live producer needed)", () => {
  it("is closed without a session or outside [opensAt, closesAt)", () => {
    expect(deriveMarketStatus({ storedStatus: "degraded", lastOk: null, session: null, at: OPENS_AT })).toBe("closed");
    expect(deriveMarketStatus({ storedStatus: "open", lastOk: null, session: SESSION, at: at(-ONE_MS) })).toBe("closed");
    expect(deriveMarketStatus({ storedStatus: "open", lastOk: null, session: SESSION, at: CLOSES_AT })).toBe("closed");
  });

  it("trusts a stored degraded status in session and derives degraded from a stale last_ok when the producer is dead", () => {
    const freshLastOk = at(ONE_MINUTE_MS);
    expect(deriveMarketStatus({ storedStatus: "degraded", lastOk: freshLastOk, session: SESSION, at: at(TWO_MINUTES_MS) })).toBe("degraded");
    expect(deriveMarketStatus({ storedStatus: "open", lastOk: freshLastOk, session: SESSION, at: at(TWO_MINUTES_MS) })).toBe("open");
    expect(deriveMarketStatus({ storedStatus: "open", lastOk: freshLastOk, session: SESSION, at: at(US_DEGRADED_AFTER_MS, freshLastOk) })).toBe("degraded");
    expect(deriveMarketStatus({ storedStatus: null, lastOk: null, session: SESSION, at: at(US_DEGRADED_AFTER_MS) })).toBe("degraded");
    expect(deriveMarketStatus({ storedStatus: "closed", lastOk: freshLastOk, session: SESSION, at: at(TWO_MINUTES_MS) })).toBe("open");
  });
});
