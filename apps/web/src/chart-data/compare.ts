import { candleTimeMillis } from "../chart/chart-time";
import type { Candle } from "./candles";

export interface CompareSeries {
  readonly symbol: string;
  readonly points: readonly { readonly time: string; readonly value: number }[];
}

export interface CompareCandles {
  readonly symbol: string;
  readonly candles: readonly Candle[];
}

export function toPercentSeries(candles: readonly Candle[], firstVisibleTime: string) {
  const threshold = candleTimeMillis(firstVisibleTime);
  const base = candles.find((candle) => candleTimeMillis(candle.time) >= threshold)?.close;
  if (base === undefined || base <= 0) return [];
  return candles.map(({ time, close }) => ({ time, value: close / base - 1 }));
}
