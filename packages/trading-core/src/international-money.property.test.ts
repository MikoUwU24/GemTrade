import { INTERNATIONAL_MARKETS } from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, it } from "vitest";

import { notionalMinorUnits } from "./international-money.js";

const MAX_QUANTITY = 1_000_000;
const MAX_PRICE = 100_000_000;
const DIVISORS = [
  INTERNATIONAL_MARKETS.us.priceDivisor,
  INTERNATIONAL_MARKETS.tse.priceDivisor,
  INTERNATIONAL_MARKETS.lse.priceDivisor,
] as const;
const RUNS = 2_000;

describe("notionalMinorUnits property", () => {
  it("rounding up exceeds rounding down by at most one minor unit, and never when exact", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: MAX_QUANTITY }),
        fc.integer({ min: 0, max: MAX_PRICE }),
        fc.constantFrom(...DIVISORS),
        (quantity, price, divisor) => {
          const up = notionalMinorUnits({ quantity, price, divisor, rounding: "up" });
          const down = notionalMinorUnits({ quantity, price, divisor, rounding: "down" });
          const exact = (quantity * price) % divisor === 0;
          return up - down === (exact ? 0 : 1);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("is the plain product with divisor 1", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: MAX_QUANTITY }), fc.integer({ min: 0, max: MAX_PRICE }), (quantity, price) =>
        notionalMinorUnits({ quantity, price, divisor: 1, rounding: "down" }) === quantity * price,
      ),
      { numRuns: RUNS },
    );
  });
});
