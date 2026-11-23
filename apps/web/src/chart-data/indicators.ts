import type { IndicatorId, IndicatorParams } from "@gemtrade/contracts";
import { computeIndicator, warmupBars } from "@gemtrade/indicators-ts";
import type { Candle } from "./candles";

export interface LinePoint {
  readonly time: string;
  readonly value: number;
}

export interface IndicatorSeries {
  readonly id: IndicatorId;
  readonly params: IndicatorParams;
  readonly outputs: Record<string, LinePoint[]>;
}

export type Pane = "price" | "volume" | "own";

const PRICE_PANE_IDS: readonly IndicatorId[] = ["sma", "ema", "bollinger"];

export function paneFor(id: IndicatorId): Pane {
  if (PRICE_PANE_IDS.includes(id)) return "price";
  return id === "volumeMa" ? "volume" : "own";
}

function toSeries(candles: readonly Candle[]) {
  return {
    high: candles.map((candle) => candle.high),
    low: candles.map((candle) => candle.low),
    close: candles.map((candle) => candle.close),
    volume: candles.map((candle) => candle.volume),
  };
}

function toVisiblePoints(
  column: readonly (number | null)[],
  candles: readonly Candle[],
  firstVisibleIndex: number,
): LinePoint[] {
  const points: LinePoint[] = [];
  column.forEach((value, index) => {
    const candle = candles[index];
    if (value === null || candle === undefined || index < firstVisibleIndex) return;
    points.push({ time: candle.time, value });
  });
  return points;
}

export function computeOverlay(params: IndicatorParams, candles: readonly Candle[]): IndicatorSeries {
  const columns = computeIndicator(params, toSeries(candles));
  // The first plottable bar is index warmupBars - 1 (BR-25); earlier values are not yet converged.
  const firstVisibleIndex = warmupBars(params) - 1;
  const outputs = Object.fromEntries(
    Object.entries(columns).map(([name, column]) => [
      name,
      toVisiblePoints(column, candles, firstVisibleIndex),
    ]),
  );
  return { id: params.id, params, outputs };
}
