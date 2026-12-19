import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  closingSide,
  conditionalTriggerQuantity,
  isConditionalTriggered,
  reduceOnlyQuantity,
  settlementGate,
} from "./conditional.js";

const NUM_RUNS = 300;
const MAX_PRICE = 1_000_000;
const MAX_QTY = 1_000_000;

const barWithInnerTrigger = fc
  .tuple(fc.integer({ min: 1, max: MAX_PRICE }), fc.integer({ min: 1, max: MAX_PRICE }), fc.double({ min: 0, max: 1, noNaN: true }))
  .map(([a, b, position]) => {
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    return { low, high, trigger: low + Math.floor((high - low) * position) };
  });

describe("conditional properties", () => {
  it("both kinds trigger for any trigger inside [low, high]", () => {
    fc.assert(
      fc.property(barWithInnerTrigger, ({ low, high, trigger }) => {
        const bar = { low, high };
        expect(isConditionalTriggered({ kind: "stop_loss", side: "sell", triggerPrice: trigger, bar })).toBe(true);
        expect(isConditionalTriggered({ kind: "take_profit", side: "sell", triggerPrice: trigger, bar })).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("neither kind triggers on the far side: stop below low, take-profit above high", () => {
    fc.assert(
      fc.property(barWithInnerTrigger, fc.integer({ min: 1, max: MAX_PRICE }), ({ low, high }, gap) => {
        const bar = { low, high };
        expect(isConditionalTriggered({ kind: "stop_loss", side: "sell", triggerPrice: low - gap, bar })).toBe(false);
        expect(isConditionalTriggered({ kind: "take_profit", side: "sell", triggerPrice: high + gap, bar })).toBe(false);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("trigger quantity never exceeds the exit quantity nor the parent's filled quantity", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_QTY }), fc.integer({ min: 1, max: MAX_QTY }), (quantity, filled) => {
        const result = conditionalTriggerQuantity({ quantity, parentFilledQty: filled });
        expect(result).not.toBeNull();
        expect(result!).toBeLessThanOrEqual(quantity);
        expect(result!).toBeLessThanOrEqual(filled);
        expect(result).toBe(Math.min(quantity, filled));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("settlement gate never defers when available shares cover the order or settlement cannot", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_QTY }),
        fc.integer({ min: 0, max: MAX_QTY }),
        fc.integer({ min: 0, max: MAX_QTY }),
        (quantity, available, pending) => {
          const gate = settlementGate({ quantity, available, pending });
          if (available >= quantity) expect(gate).toBe("trigger");
          if (available + pending < quantity) expect(gate).toBe("trigger");
          if (gate === "defer") expect(available + pending).toBeGreaterThanOrEqual(quantity);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

const MAX_REDUCE_QTY = 500;

describe("reduceOnlyQuantity properties", () => {
  it("reduceOnlyQuantity never exceeds the closable position and never opens one (FRF2)", () => {
    fc.assert(
      fc.property(
        fc.record({
          quantity: fc.integer({ min: 1, max: MAX_REDUCE_QTY }),
          side: fc.constantFrom("buy" as const, "sell" as const),
          netQuantity: fc.integer({ min: -MAX_REDUCE_QTY, max: MAX_REDUCE_QTY }),
          pendingCloseQuantity: fc.integer({ min: 0, max: MAX_REDUCE_QTY }),
        }),
        (input) => {
          const { quantity, side, netQuantity, pendingCloseQuantity } = input;
          const result = reduceOnlyQuantity(input);
          const closable = (side === "sell" ? netQuantity : -netQuantity) - pendingCloseQuantity;
          if (result === null) return closingSide(netQuantity) !== side || closable <= 0;
          return result > 0 && result <= quantity && result <= closable;
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
