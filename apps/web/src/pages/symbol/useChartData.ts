import type { IndicatorParams, PriceClass, Timeframe } from "@gemtrade/contracts";
import { useMemo } from "react";
import { barsLimit, computeOverlay, toCandles } from "../../chart-data";
import { useBars } from "./useBars";
import { useLiveCandles } from "./use-live-candles";

interface ChartDataRequest {
  readonly symbol: string;
  /** Realtime channel code (front-month contract for VN30F1M); "" until the instrument is known. */
  readonly liveSymbol: string;
  readonly tf: Timeframe;
  readonly indicators: readonly IndicatorParams[];
  readonly timeZone?: string | undefined;
  readonly priceClass?: PriceClass | undefined;
  readonly enabled?: boolean | undefined;
}

export function useChartData({
  symbol,
  liveSymbol,
  tf,
  indicators,
  timeZone,
  priceClass,
  enabled = true,
}: ChartDataRequest) {
  const { data, error, isPending } = useBars({ symbol, tf, limit: barsLimit(indicators) }, { enabled });
  const basePriced = useMemo(
    () => (data ? { candles: toCandles(data.bars, data.priceScale), priceScale: data.priceScale } : undefined),
    [data],
  );
  const { candles, indicatorCandles } = useLiveCandles({
    symbol,
    liveSymbol,
    tf,
    baseCandles: basePriced?.candles,
    priceScale: basePriced?.priceScale ?? 0,
    timeZone,
    priceClass,
  });
  const priced = useMemo(
    () => (basePriced && candles ? { candles, priceScale: basePriced.priceScale } : undefined),
    [basePriced, candles],
  );
  const series = useMemo(
    () => (indicatorCandles ? indicators.map((params) => computeOverlay(params, indicatorCandles)) : []),
    [indicatorCandles, indicators],
  );
  return { priced, series, error, isPending };
}
