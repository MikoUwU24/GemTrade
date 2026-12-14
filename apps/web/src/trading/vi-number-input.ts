import { CURRENCY_MINOR_DIGITS, type Currency } from "@gemtrade/contracts";

const GROUPED_INTEGER = /^\d{1,3}(?:\.\d{3})+$/;
const PLAIN_INTEGER = /^\d+$/;
const PLAIN_DECIMAL = /^(\d+)[.,](\d+)$/;

/** "1.000" -> "1000", "1000" -> "1000"; anything else (wrong grouping, letters) -> null. */
function integerDigits(raw: string): string | null {
  if (PLAIN_INTEGER.test(raw)) return raw;
  if (GROUPED_INTEGER.test(raw)) return raw.replaceAll(".", "");
  return null;
}

/**
 * Splits a typed price into integer and fraction digits the way vi-VN writes numbers
 * (`.` groups thousands, `,` marks decimals): "44.500" -> 44500, "1.300,0" -> 1300.0.
 * A lone `.` that does not form 3-digit groups ("1300.5") is read as a decimal point,
 * since that is what a user pasting an English number means.
 */
function splitPrice(raw: string): { readonly whole: string; readonly fraction: string } | null {
  const commaAt = raw.indexOf(",");
  if (commaAt !== -1) {
    const whole = integerDigits(raw.slice(0, commaAt));
    const fraction = raw.slice(commaAt + 1);
    return whole !== null && PLAIN_INTEGER.test(fraction) ? { whole, fraction } : null;
  }
  const whole = integerDigits(raw);
  if (whole !== null) return { whole, fraction: "" };
  const decimal = PLAIN_DECIMAL.exec(raw);
  return decimal ? { whole: decimal[1]!, fraction: decimal[2]! } : null;
}

/** Typed price -> integer price units (`value × 10^priceScale`), or null when not a valid price. */
export function parsePriceInput(raw: string, priceScale: number): number | null {
  const parts = splitPrice(raw.trim());
  if (parts === null || parts.fraction.length > priceScale) return null;
  const scaled = Number(parts.whole + parts.fraction.padEnd(priceScale, "0"));
  return Number.isSafeInteger(scaled) && scaled > 0 ? scaled : null;
}

/** Typed share/contract count ("1.000" -> 1000), or null when not a positive integer. */
export function parseQuantityInput(raw: string): number | null {
  const digits = integerDigits(raw.trim());
  if (digits === null) return null;
  const quantity = Number(digits);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

/** Typed currency amount -> minor integer units for `currency`, or null when invalid. */
export function parseMoneyInput(raw: string, currency: Currency): number | null {
  return parsePriceInput(raw, CURRENCY_MINOR_DIGITS[currency]);
}
