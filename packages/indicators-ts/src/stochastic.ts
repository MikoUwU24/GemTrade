import { assertPeriod } from "./period.js";
import { createSma } from "./sma.js";
import type { Hlc, Stream, StochPoint } from "./types.js";

const PERCENT_MAX = 100;
const PERCENT_NEUTRAL = 50;

export function createStochastic(
  k: number,
  smooth: number,
  d: number,
): Stream<Hlc, StochPoint | null> {
  assertPeriod("k", k);
  const smoothK = createSma(smooth);
  const signalD = createSma(d);
  const highs: number[] = [];
  const lows: number[] = [];
  return {
    next({ high, low, close }) {
      highs.push(high);
      lows.push(low);
      if (highs.length > k) {
        highs.shift();
        lows.shift();
      }
      if (highs.length < k) return null;
      const highest = Math.max(...highs);
      const lowest = Math.min(...lows);
      const rawK =
        highest === lowest ? PERCENT_NEUTRAL : (PERCENT_MAX * (close - lowest)) / (highest - lowest);
      const percentK = smoothK.next(rawK);
      if (percentK === null) return null;
      return { k: percentK, d: signalD.next(percentK) };
    },
  };
}
