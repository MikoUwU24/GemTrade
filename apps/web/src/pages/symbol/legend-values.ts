import type { Candle, IndicatorSeries } from "../../chart-data";
import { formatNumber } from "../../lib/format-number";

export const MISSING_VALUE = "—";

export const formatOptional = (value: number | undefined, format: (value: number) => string = formatNumber): string =>
  value === undefined ? MISSING_VALUE : format(value);

/** Candle under the crosshair, or the last candle when the cursor is outside the chart. */
export function candleAt(candles: readonly Candle[], time: string | null): Candle | undefined {
  const hovered = time === null ? undefined : candles.find((candle) => candle.time === time);
  return hovered ?? candles.at(-1);
}

export function outputValuesAt(series: IndicatorSeries, time: string | undefined): { name: string; value: string; raw: number | undefined }[] {
  return Object.entries(series.outputs).map(([name, points]) => {
    const raw = points.find((point) => point.time === time)?.value;
    return { name, value: formatOptional(raw), raw };
  });
}
