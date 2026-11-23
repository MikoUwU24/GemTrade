import { assertPeriod } from "./period.js";
import type { BandPoint, Stream } from "./types.js";

const SQUARE_EXPONENT = 2;

export function createBollinger(n: number, k: number): Stream<number, BandPoint | null> {
  assertPeriod("n", n);
  const window: number[] = [];
  return {
    next(input) {
      window.push(input);
      if (window.length > n) window.shift();
      if (window.length < n) return null;
      // Variance is recomputed per window: a running sum of squares drifts on large prices.
      const middle = window.reduce((sum, x) => sum + x, 0) / n;
      const variance = window.reduce((sum, x) => sum + (x - middle) ** SQUARE_EXPONENT, 0) / n;
      const band = k * Math.sqrt(variance);
      return { upper: middle + band, middle, lower: middle - band };
    },
  };
}
