import { assertSafeInt } from "./money.js";

export type MinorRounding = "up" | "down";

const ONE = 1n;

/**
 * D3: `quantity × price` converted from the market's price units into the wallet's minor unit.
 * `divisor` is `INTERNATIONAL_MARKETS[market].priceDivisor` (LSE 100: prices are hundredths of a
 * penny; TSE 10: prices are tenths of a yen). Buy costs and holds round up, sell proceeds round down.
 * BigInt keeps the product exact past 2^53.
 */
export function notionalMinorUnits(input: {
  readonly quantity: number;
  readonly price: number;
  readonly divisor: number;
  readonly rounding: MinorRounding;
}): number {
  const { quantity, price, divisor, rounding } = input;
  assertSafeInt(quantity, "notionalQuantity");
  assertSafeInt(price, "notionalPrice");
  if (!Number.isSafeInteger(divisor) || divisor <= 0) {
    throw new RangeError(`notional divisor must be a positive integer (got ${String(divisor)})`);
  }
  const product = BigInt(quantity) * BigInt(price);
  const bigDivisor = BigInt(divisor);
  const quotient = rounding === "up" ? (product + bigDivisor - ONE) / bigDivisor : product / bigDivisor;
  return assertSafeInt(Number(quotient), "notionalMinorUnits");
}
