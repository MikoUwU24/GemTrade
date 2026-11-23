import { assertPeriod } from "./period.js";
import type { Hlc, Stream } from "./types.js";

export function createAtr(n: number): Stream<Hlc, number | null> {
  assertPeriod("n", n);
  let index = -1;
  let previousClose = 0;
  let atr = 0;
  return {
    next({ high, low, close }) {
      index += 1;
      const range =
        index === 0
          ? high - low
          : Math.max(high - low, Math.abs(high - previousClose), Math.abs(low - previousClose));
      previousClose = close;
      if (index < n) {
        atr += range / n;
        return index === n - 1 ? atr : null;
      }
      atr = (atr * (n - 1) + range) / n;
      return atr;
    },
  };
}
