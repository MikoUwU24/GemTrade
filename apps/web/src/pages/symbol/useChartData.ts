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
  const candles = useMemo(() => (data ? toCandles(data.bars, data.priceScale) : undefined), [data]);
  const series = useMemo(
    () => (candles ? indicators.map((params) => computeOverlay(params, candles)) : []),
    [candles, indicators],
  );
  return { candles, series, error, isPending };
}
