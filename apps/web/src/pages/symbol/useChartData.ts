import type { IndicatorParams, Timeframe } from "@gemtrade/contracts";
import { useMemo } from "react";
import { barsLimit, computeOverlay, toCandles } from "../../chart-data";
import { useBars } from "./useBars";

interface ChartDataRequest {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly indicators: readonly IndicatorParams[];
}

export function useChartData({ symbol, tf, indicators }: ChartDataRequest) {
  const { data, error, isPending } = useBars(symbol, tf, barsLimit(indicators));
  const priced = useMemo(
    () => (data ? { candles: toCandles(data.bars, data.priceScale), priceScale: data.priceScale } : undefined),
    [data],
  );
  const candles = priced?.candles;
  const series = useMemo(
    () => (candles ? indicators.map((params) => computeOverlay(params, candles)) : []),
    [candles, indicators],
  );
  return { priced, series, error, isPending };
}
