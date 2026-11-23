import { createEma } from "./ema.js";
import type { MacdPoint, Stream } from "./types.js";

export function createMacd(
  fast: number,
  slow: number,
  signal: number,
): Stream<number, MacdPoint | null> {
  const fastEma = createEma(fast);
  const slowEma = createEma(slow);
  const signalEma = createEma(signal);
  return {
    next(input) {
      const fastValue = fastEma.next(input);
      const slowValue = slowEma.next(input);
      if (fastValue === null || slowValue === null) return null;
      const macd = fastValue - slowValue;
      const signalValue = signalEma.next(macd);
      return {
        macd,
        signal: signalValue,
        hist: signalValue === null ? null : macd - signalValue,
      };
    },
  };
}
