import { CURRENCY_MINOR_DIGITS, type Currency } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { formatMoney } from "./money";

const LOCALE = "vi-VN";
const DECIMAL_BASE = 10;
const USD_SAMPLE_MINOR = 3_386_500;
const USD_SAMPLE_MAJOR = 33_865;
const USD_CENTS_MINOR = 123;
const USD_CENTS_MAJOR = 1.23;
const EUR_SAMPLE_MINOR = 123_450;
const EUR_SAMPLE_MAJOR = 1234.5;
const GBP_SAMPLE_MINOR = 99_900;
const GBP_SAMPLE_MAJOR = 999;
const JPY_SAMPLE_MINOR = 15_000;
const VND_SAMPLE_MINOR = 44_500;

function expectedCurrency(major: number, currency: Currency): string {
  const digits = CURRENCY_MINOR_DIGITS[currency];
  return new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(major);
}

describe("formatMoney", () => {
  it("formats USD minor units with vi-VN currency formatting", () => {
    const expected = new Intl.NumberFormat(LOCALE, { style: "currency", currency: "USD" }).format(USD_SAMPLE_MAJOR);
    expect(formatMoney(USD_SAMPLE_MINOR, "USD")).toBe(expected);
    expect(formatMoney(USD_CENTS_MINOR, "USD")).toBe(expectedCurrency(USD_CENTS_MAJOR, "USD"));
    expect(formatMoney(0, "USD")).toBe(expectedCurrency(0, "USD"));
  });

  it("keeps VND unchanged with 0 minor digits", () => {
    const expected = new Intl.NumberFormat(LOCALE, { style: "currency", currency: "VND" }).format(VND_SAMPLE_MINOR);
    expect(formatMoney(VND_SAMPLE_MINOR, "VND")).toBe(expected);
  });

  it.each<{ currency: Currency; amountMinor: number; major: number }>([
    { currency: "EUR", amountMinor: EUR_SAMPLE_MINOR, major: EUR_SAMPLE_MAJOR },
    { currency: "GBP", amountMinor: GBP_SAMPLE_MINOR, major: GBP_SAMPLE_MAJOR },
    {
      currency: "JPY",
      amountMinor: JPY_SAMPLE_MINOR,
      major: JPY_SAMPLE_MINOR / DECIMAL_BASE ** CURRENCY_MINOR_DIGITS.JPY,
    },
  ])("formats $currency using its minor digits", ({ currency, amountMinor, major }) => {
    expect(formatMoney(amountMinor, currency)).toBe(expectedCurrency(major, currency));
  });
});
