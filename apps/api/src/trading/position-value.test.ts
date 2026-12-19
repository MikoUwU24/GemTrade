import type { FxRates } from "@gemtrade/trading-core";
import { describe, expect, it, vi } from "vitest";

import { positionValueUsdCents } from "./international-account.js";

const RATES = new Map<keyof FxRates, string>([
  ["GBPUSD", "1.2500"],
  ["USDJPY", "155.0000"],
]);
const context = { rates: RATES, accountId: "acc-1", log: { warn: vi.fn() } };

const VOD_QTY = 10;
const VOD_CLOSE = 123_450; // 1 234,50 GBX in hundredths of a penny
const VOD_USD_CENTS = 15_431; // 12 345 p x 1,25 = 15 431,25 cents, floored
const TOYOTA_QTY = 100;
const TOYOTA_CLOSE = 28_340; // 2 834,0 ¥ in tenths of a yen
const TOYOTA_USD_CENTS = 182_838; // 283 400 ¥ / 155 = 1 828,387 USD, floored to the cent
const AAPL_QTY = 3;
const AAPL_CLOSE = 33_865;
const AVG_COST_PENCE = 1_242;
const GBPUSD_HUNDREDTHS = 125;
const HUNDRED = 100;

describe("positionValueUsdCents (F-31, D3)", () => {
  it("divides LSE and TSE closes down to pence and yen before converting to USD", () => {
    expect(positionValueUsdCents({ symbol: "VOD.L", qty: VOD_QTY, close: VOD_CLOSE, avgCost: 0 }, context)).toBe(VOD_USD_CENTS);
    expect(positionValueUsdCents({ symbol: "7203.T", qty: TOYOTA_QTY, close: TOYOTA_CLOSE, avgCost: 0 }, context)).toBe(TOYOTA_USD_CENTS);
  });

  it("keeps US positions at quantity x close cents", () => {
    expect(positionValueUsdCents({ symbol: "AAPL.US", qty: AAPL_QTY, close: AAPL_CLOSE, avgCost: 0 }, context)).toBe(AAPL_QTY * AAPL_CLOSE);
  });

  it("falls back to the average cost, already in the wallet's minor unit, without a close", () => {
    const pence = VOD_QTY * AVG_COST_PENCE;
    const expected = Math.floor((pence * GBPUSD_HUNDREDTHS) / HUNDRED);
    expect(positionValueUsdCents({ symbol: "VOD.L", qty: VOD_QTY, close: null, avgCost: AVG_COST_PENCE }, context)).toBe(expected);
  });
});
