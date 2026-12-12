import { describe, expect, it } from "vitest";

import { atoAuctionBarStartMs, isAtoLapsedAt } from "./index.js";

const TRADING_DATE = "2026-11-23";
const AUCTION_BAR_MS = Date.parse("2026-11-23T09:15:00+07:00");
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const PRE_AUCTION_MS = 300_000;
const NY_TIME_ZONE = "America/New_York";

describe("ATO lifetime (review I8)", () => {
  it("the opening-auction bar is the 09:15 VN minute that carries the ATO prints", () => {
    expect(atoAuctionBarStartMs(TRADING_DATE)).toBe(AUCTION_BAR_MS);
  });

  it.each([
    ["09:10 bar (before the auction)", AUCTION_BAR_MS - PRE_AUCTION_MS, false],
    ["09:15 auction bar", AUCTION_BAR_MS, false],
    ["09:16 first continuous-only bar", AUCTION_BAR_MS + MINUTE_MS, true],
    ["next trading date", AUCTION_BAR_MS + DAY_MS, true],
  ])("%s → lapsed %s", (_label, atMs, lapsed) => {
    expect(isAtoLapsedAt({ tradingDate: TRADING_DATE, atMs })).toBe(lapsed);
  });

  it("uses the supplied timeZone across the 2027-03-14 America/New_York DST spring-forward", () => {
    const estBarMs = Date.parse("2027-03-13T14:15:00Z"); // 09:15 EST (UTC-5)
    const edtBarMs = Date.parse("2027-03-14T13:15:00Z"); // 09:15 EDT (UTC-4)
    expect(atoAuctionBarStartMs("2027-03-13", NY_TIME_ZONE)).toBe(estBarMs);
    expect(atoAuctionBarStartMs("2027-03-14", NY_TIME_ZONE)).toBe(edtBarMs);
    expect(isAtoLapsedAt({ tradingDate: "2027-03-14", atMs: edtBarMs, timeZone: NY_TIME_ZONE })).toBe(false);
    expect(isAtoLapsedAt({ tradingDate: "2027-03-14", atMs: edtBarMs + MINUTE_MS, timeZone: NY_TIME_ZONE })).toBe(true);
  });
});
