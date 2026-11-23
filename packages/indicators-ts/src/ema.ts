import { assertPeriod } from "./period.js";
import { createSma } from "./sma.js";
import type { Stream } from "./types.js";

const SMOOTHING_NUMERATOR = 2;

export function createEma(n: number): Stream<number, number | null> {
  assertPeriod("n", n);
  const seed = createSma(n);
  const alpha = SMOOTHING_NUMERATOR / (n + 1);
  let ema: number | null = null;
  return {
    next(input) {
      const seeded = seed.next(input);
      ema = ema === null ? seeded : alpha * input + (1 - alpha) * ema;
      return ema;
    },
  };
}
