import { FX_SPREAD_BPS, WALLET_CURRENCIES } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { applyFx, FX_RATE_SCALE, fxQuote, parseFxRate } from "./index.js";

const SAMPLE_RATES = {
  EURUSD: "1.08450000",
  GBPUSD: "1.26500000",
  USDJPY: "153.25",
} as const;

const CLEAN_RATES = {
  EURUSD: "1.08",
  GBPUSD: "1.25",
  USDJPY: "150",
} as const;

const EXPECTED_SCALE = 100_000_000n;
const EXPECTED_EUR_USD = 108_450_000n;
const EXPECTED_USD_JPY = 15_325_000_000n;
const EXPECTED_WHOLE_JPY = 15_000_000_000n;
const ONE_SCALED_UNIT = 1n;

describe("parseFxRate", () => {
  it("parses valid positive decimal strings into bigint scaled by 1e8", () => {
    expect(FX_RATE_SCALE).toBe(EXPECTED_SCALE);
    expect(parseFxRate("1.08450000")).toBe(EXPECTED_EUR_USD);
    expect(parseFxRate("153.25")).toBe(EXPECTED_USD_JPY);
    expect(parseFxRate("150")).toBe(EXPECTED_WHOLE_JPY);
    expect(parseFxRate("0.00000001")).toBe(ONE_SCALED_UNIT);
  });

  it.each([
    "",
    "0",
    "0.00000000",
    "-1.0845",
    "+1.0845",
    "NaN",
    "Infinity",
    "1.084500001",
    "1.",
    ".5",
    " 1.08",
    "1.08 ",
    "1e2",
    "abc",
  ])("rejects invalid rate string %j", (raw) => {
    expect(() => parseFxRate(raw)).toThrow(RangeError);
  });
});

describe("fxQuote", () => {
  it("computes direct and USD-crossed rational rates in lowest terms", () => {
    expect(fxQuote("EUR", "USD", CLEAN_RATES)).toEqual({ num: 27n, den: 25n });
    expect(fxQuote("USD", "EUR", CLEAN_RATES)).toEqual({ num: 25n, den: 27n });
    expect(fxQuote("GBP", "USD", CLEAN_RATES)).toEqual({ num: 5n, den: 4n });
    expect(fxQuote("USD", "GBP", CLEAN_RATES)).toEqual({ num: 4n, den: 5n });
    expect(fxQuote("USD", "JPY", CLEAN_RATES)).toEqual({ num: 150n, den: 1n });
    expect(fxQuote("JPY", "USD", CLEAN_RATES)).toEqual({ num: 1n, den: 150n });
    expect(fxQuote("EUR", "GBP", CLEAN_RATES)).toEqual({ num: 108n, den: 125n });
    expect(fxQuote("GBP", "EUR", CLEAN_RATES)).toEqual({ num: 125n, den: 108n });
    expect(fxQuote("EUR", "JPY", CLEAN_RATES)).toEqual({ num: 162n, den: 1n });
    expect(fxQuote("JPY", "EUR", CLEAN_RATES)).toEqual({ num: 1n, den: 162n });
    expect(fxQuote("GBP", "JPY", CLEAN_RATES)).toEqual({ num: 375n, den: 2n });
    expect(fxQuote("JPY", "GBP", CLEAN_RATES)).toEqual({ num: 2n, den: 375n });
  });

  it("returns 1/1 for identical currencies while still validating rates", () => {
    for (const currency of WALLET_CURRENCIES) {
      expect(fxQuote(currency, currency, SAMPLE_RATES)).toEqual({ num: 1n, den: 1n });
    }
    expect(() => fxQuote("USD", "USD", { ...SAMPLE_RATES, EURUSD: "0" })).toThrow(RangeError);
  });

  it("produces exact reciprocals for every pair", () => {
    for (const from of WALLET_CURRENCIES) {
      for (const to of WALLET_CURRENCIES) {
        const forward = fxQuote(from, to, SAMPLE_RATES);
        const reverse = fxQuote(to, from, SAMPLE_RATES);
        expect(forward.num).toBe(reverse.den);
        expect(forward.den).toBe(reverse.num);
      }
    }
  });
});

const HUNDRED_USD_CENTS = 10_000;
const FIFTEEN_THOUSAND_JPY = 15_000;

describe("applyFx USD/JPY conversions", () => {
  it("converts between USD (2 minor digits) and JPY (0 minor digits)", () => {
    const expectedJpy = 14_985;
    const expectedUsdCents = 9_990;
    expect(
      applyFx({
        amountFromMinor: HUNDRED_USD_CENTS,
        from: "USD",
        to: "JPY",
        rate: fxQuote("USD", "JPY", CLEAN_RATES),
        spreadBps: FX_SPREAD_BPS,
      }),
    ).toBe(expectedJpy);
    expect(
      applyFx({
        amountFromMinor: FIFTEEN_THOUSAND_JPY,
        from: "JPY",
        to: "USD",
        rate: fxQuote("JPY", "USD", CLEAN_RATES),
        spreadBps: FX_SPREAD_BPS,
      }),
    ).toBe(expectedUsdCents);
  });
});

describe("applyFx rounding and edge cases", () => {
  it("floors fractional minor units against the user and handles zero spread / zero amount", () => {
    // 10000 * (2000/2169) * (9990/10000) = 9211.618... -> floor = 9211 (never rounds up)
    const expectedEurCents = 9_211;
    expect(
      applyFx({
        amountFromMinor: HUNDRED_USD_CENTS,
        from: "USD",
        to: "EUR",
        rate: fxQuote("USD", "EUR", SAMPLE_RATES),
        spreadBps: FX_SPREAD_BPS,
      }),
    ).toBe(expectedEurCents);
    expect(
      applyFx({
        amountFromMinor: HUNDRED_USD_CENTS,
        from: "USD",
        to: "JPY",
        rate: fxQuote("USD", "JPY", CLEAN_RATES),
        spreadBps: 0,
      }),
    ).toBe(FIFTEEN_THOUSAND_JPY);
    expect(
      applyFx({
        amountFromMinor: 0,
        from: "USD",
        to: "EUR",
        rate: fxQuote("USD", "EUR", SAMPLE_RATES),
        spreadBps: FX_SPREAD_BPS,
      }),
    ).toBe(0);
  });
});

describe("applyFx validation", () => {
  it("rejects invalid amounts, spreads, and non-positive rational rates", () => {
    const validRate = { num: 1n, den: 1n };
    expect(() =>
      applyFx({ amountFromMinor: -1, from: "USD", to: "EUR", rate: validRate, spreadBps: FX_SPREAD_BPS }),
    ).toThrow(RangeError);
    expect(() =>
      applyFx({ amountFromMinor: 1.5, from: "USD", to: "EUR", rate: validRate, spreadBps: FX_SPREAD_BPS }),
    ).toThrow(RangeError);
    expect(() =>
      applyFx({ amountFromMinor: 100, from: "USD", to: "EUR", rate: validRate, spreadBps: -1 }),
    ).toThrow(RangeError);
    expect(() =>
      applyFx({ amountFromMinor: 100, from: "USD", to: "EUR", rate: validRate, spreadBps: 10_000 }),
    ).toThrow(RangeError);
    expect(() =>
      applyFx({ amountFromMinor: 100, from: "USD", to: "EUR", rate: { num: 0n, den: 1n }, spreadBps: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      applyFx({ amountFromMinor: 100, from: "USD", to: "EUR", rate: { num: 1n, den: 0n }, spreadBps: 0 }),
    ).toThrow(RangeError);
  });
});
