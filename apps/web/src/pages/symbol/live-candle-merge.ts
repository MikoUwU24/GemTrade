import type { Bar1m } from "@gemtrade/contracts";

import type { Candle } from "../../chart-data";

const DECIMAL_BASE = 10;
const IDX_OPEN = 1;
const IDX_HIGH = 2;
const IDX_LOW = 3;
const IDX_CLOSE = 4;
const IDX_VOLUME = 5;

export function mergeLiveBar(
  candles: readonly Candle[],
  bar: Bar1m,
  closedOrOptions: boolean | { readonly closed: boolean; readonly priceScale?: number },
): Candle[] {
  const priceScale =
    typeof closedOrOptions === "boolean" ? 0 : (closedOrOptions.priceScale ?? 0);
  const divisor = DECIMAL_BASE ** priceScale;
  const barTime = bar[0];
  const nextCandle: Candle = {
    time: String(barTime),
    open: bar[IDX_OPEN] / divisor,
    high: bar[IDX_HIGH] / divisor,
    low: bar[IDX_LOW] / divisor,
    close: bar[IDX_CLOSE] / divisor,
    volume: bar[IDX_VOLUME],
  };

  const last = candles.at(-1);
  if (!last) return [nextCandle];
  const lastTime = Number(last.time);
  if (!Number.isFinite(lastTime)) return [...candles];
  if (barTime < lastTime) return [...candles];
  if (barTime === lastTime) {
    return [...candles.slice(0, -1), nextCandle];
  }
  return [...candles, nextCandle];
}

export function mergeGapFillCandles(
  baseCandles: readonly Candle[],
  gapCandles: readonly Candle[],
): Candle[] {
  if (gapCandles.length === 0) return [...baseCandles];
  const byTime = new Map<string, Candle>();
  for (const candle of baseCandles) byTime.set(candle.time, candle);
  for (const candle of gapCandles) byTime.set(candle.time, candle);
  return [...byTime.values()].sort((first, second) => Number(first.time) - Number(second.time));
}

export function closedBarsToCandles(bars: readonly Bar1m[], priceScale: number): Candle[] {
  return bars.reduce<Candle[]>((candles, bar) => mergeLiveBar(candles, bar, { closed: true, priceScale }), []);
}
