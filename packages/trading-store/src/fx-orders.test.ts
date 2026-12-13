import { FX_SPREAD_BPS } from "@gemtrade/contracts";
import { fxQuote, isBalanced } from "@gemtrade/trading-core";
import { describe, expect, it } from "vitest";

import {
  formatFxRate,
  fxFillIdempotencyKey,
  fxFillPostings,
  fxHoldIdempotencyKey,
  fxHoldPostings,
  fxReleaseIdempotencyKey,
  fxReleasePostings,
} from "./fx-orders.js";

const SAMPLE_ACCOUNT_ID = "00000000-0000-4000-8000-000000000010";
const SAMPLE_ORDER_ID = "00000000-0000-4000-8000-000000000020";
const AMOUNT_FROM = 100_000;
const AMOUNT_TO = 90_818;
const INVALID_SPREAD_BPS = 10_000;

describe("fx-orders store helpers", () => {
  it("formats spread-adjusted rates with pure bigint precision to 8 decimals", () => {
    const rates = { EURUSD: "1.10000000", GBPUSD: "1.25000000", USDJPY: "150.00000000" };
    expect(formatFxRate(fxQuote("USD", "EUR", rates), FX_SPREAD_BPS)).toBe("0.90818181");
    expect(formatFxRate(fxQuote("EUR", "USD", rates), FX_SPREAD_BPS)).toBe("1.09890000");
    expect(formatFxRate(fxQuote("USD", "JPY", rates), FX_SPREAD_BPS)).toBe("149.85000000");
    expect(formatFxRate(fxQuote("JPY", "GBP", rates), FX_SPREAD_BPS)).toBe("0.00532800");
    expect(formatFxRate(fxQuote("EUR", "JPY", rates), FX_SPREAD_BPS)).toBe("164.83500000");
  });

  it("rejects non-positive rates, invalid spreads, and 8-decimal underflow", () => {
    expect(() => formatFxRate({ num: 0n, den: 1n }, FX_SPREAD_BPS)).toThrow(RangeError);
    expect(() => formatFxRate({ num: 1n, den: 1n }, INVALID_SPREAD_BPS)).toThrow(RangeError);
    expect(() => formatFxRate({ num: 1n, den: 1_000_000_000n }, FX_SPREAD_BPS)).toThrow(RangeError);
  });

  it("builds balanced hold, release, and fill postings and deterministic idempotency keys", () => {
    expect(fxHoldIdempotencyKey(SAMPLE_ORDER_ID)).toBe(`fx_hold:${SAMPLE_ORDER_ID}`);
    expect(fxFillIdempotencyKey(SAMPLE_ORDER_ID)).toBe(`fx_fill:${SAMPLE_ORDER_ID}`);
    expect(fxReleaseIdempotencyKey(SAMPLE_ORDER_ID)).toBe(`fx_release:${SAMPLE_ORDER_ID}`);

    expect(
      isBalanced(fxHoldPostings({ accountId: SAMPLE_ACCOUNT_ID, currency: "USD", amount: AMOUNT_FROM })),
    ).toBe(true);
    expect(
      isBalanced(fxReleasePostings({ accountId: SAMPLE_ACCOUNT_ID, currency: "USD", amount: AMOUNT_FROM })),
    ).toBe(true);
    expect(
      isBalanced(
        fxFillPostings({
          accountId: SAMPLE_ACCOUNT_ID,
          fromCurrency: "USD",
          toCurrency: "EUR",
          amountFrom: AMOUNT_FROM,
          amountTo: AMOUNT_TO,
        }),
      ),
    ).toBe(true);
  });
});
