import fc from "fast-check";
import { describe, it } from "vitest";

import { averageCostAfterSplit, splitOutcome } from "./corporate-actions.js";

const MAX_QUANTITY = 5_000;
const MAX_RATIO = 20;
const MAX_AVG_COST = 10_000_000;
const RUNS = 2_000;

describe("averageCostAfterSplit property", () => {
  it("never goes negative whatever was held, sold or bought before the apply", () => {
    fc.assert(
      fc.property(
        fc.record({
          numerator: fc.integer({ min: 1, max: MAX_RATIO }),
          denominator: fc.integer({ min: 1, max: MAX_RATIO }),
          entitled: fc.integer({ min: 1, max: MAX_QUANTITY }),
          available: fc.integer({ min: 0, max: MAX_QUANTITY }),
          averageCost: fc.integer({ min: 0, max: MAX_AVG_COST }),
        }),
        ({ numerator, denominator, entitled, available, averageCost }) => {
          const outcome = splitOutcome({
            entitled, available, ratioNumerator: numerator, ratioDenominator: denominator, previousClose: averageCost,
          });
          const average = averageCostAfterSplit({
            averageCost, quantityBefore: available, entitled, appliedDelta: outcome.appliedDelta,
            ratioNumerator: numerator, ratioDenominator: denominator,
          });
          return Number.isSafeInteger(average) && average >= 0;
        },
      ),
      { numRuns: RUNS },
    );
  });
});
