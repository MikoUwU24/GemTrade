import { assertPeriod } from "./period.js";
import type { Stream } from "./types.js";

const RSI_MAX = 100;
const RSI_NEUTRAL = 50;

function toRsi(avgGain: number, avgLoss: number): number {
  if (avgLoss === 0) return avgGain > 0 ? RSI_MAX : RSI_NEUTRAL;
  return RSI_MAX - RSI_MAX / (1 + avgGain / avgLoss);
}

export function createRsi(n: number): Stream<number, number | null> {
  assertPeriod("n", n);
  let index = -1;
  let previousClose = 0;
  let avgGain = 0;
  let avgLoss = 0;
  return {
    next(input) {
      index += 1;
      const previous = previousClose;
      previousClose = input;
      if (index === 0) return null;
      const gain = Math.max(input - previous, 0);
      const loss = Math.max(previous - input, 0);
      if (index <= n) {
        avgGain += gain / n;
        avgLoss += loss / n;
        return index === n ? toRsi(avgGain, avgLoss) : null;
      }
      avgGain = (avgGain * (n - 1) + gain) / n;
      avgLoss = (avgLoss * (n - 1) + loss) / n;
      return toRsi(avgGain, avgLoss);
    },
  };
}
