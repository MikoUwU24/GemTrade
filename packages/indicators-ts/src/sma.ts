import { assertPeriod } from "./period.js";
import type { Stream } from "./types.js";

export function createSma(n: number): Stream<number, number | null> {
  assertPeriod("n", n);
  const ring = new Array<number>(n).fill(0);
  let count = 0;
  let sum = 0;
  return {
    next(input) {
      const slot = count % n;
      if (count >= n) sum -= ring[slot] ?? 0;
      ring[slot] = input;
      sum += input;
      count += 1;
      return count >= n ? sum / n : null;
    },
  };
}
