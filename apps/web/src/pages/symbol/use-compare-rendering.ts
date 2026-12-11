import { useEffect, useState } from "react";

import { toPercentSeries, type CompareCandles } from "../../chart-data/compare";
import type { ChartSurface } from "../../chart/surface";

type CompareSurface = Pick<ChartSurface, "setCompare" | "firstVisibleTime" | "onViewportChange">;

export function useCompareRendering(surface: CompareSurface | null, { symbol, candles }: CompareCandles, comparison: readonly CompareCandles[]) {
  const [first, setFirst] = useState<string | null>(null);
  useEffect(() => {
    if (!surface || comparison.length === 0) return undefined;
    const update = () => setFirst(surface.firstVisibleTime());
    update();
    return surface.onViewportChange(update);
  }, [comparison, surface]);
  useEffect(() => {
    const base = first ?? candles[0]?.time;
    if (!surface) return;
    if (base === undefined || comparison.length === 0) {
      surface.setCompare([]);
      return;
    }
    surface.setCompare([{ symbol, candles }, ...comparison].map((item) => ({
      symbol: item.symbol,
      points: toPercentSeries(item.candles, base),
    })));
  }, [candles, comparison, first, surface, symbol]);
}
