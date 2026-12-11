import type { Candle } from "./candles";

const PAIR_SIZE = 2;
const OHLC_SIZE = 4;

export function toHeikinAshi(candles: readonly Candle[]): Candle[] {
  let previous: Candle | undefined;
  return candles.map((real) => {
    const { open, high, low, close } = real;
    const haOpen = previous ? (previous.open + previous.close) / PAIR_SIZE : (open + close) / PAIR_SIZE;
    const haClose = (open + high + low + close) / OHLC_SIZE;
    const converted = { ...real, open: haOpen, close: haClose, high: Math.max(high, haOpen, haClose), low: Math.min(low, haOpen, haClose) };
    previous = converted;
    return converted;
  });
}
