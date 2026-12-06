import { useEffect, useRef, useState, type RefObject } from "react";
import type { ChartSurface } from "../../chart/surface";
import { readChartPalette } from "../../chart/chart-palette";
import { useChartSurfaceFactory } from "../../chart/surface-context";
import type { Candle, IndicatorSeries } from "../../chart-data";
import { useTheme } from "../../theme/theme-context";

function useChartSurface(chartContainer: RefObject<HTMLElement | null>): ChartSurface | null {
  const createSurface = useChartSurfaceFactory();
  const [surface, setSurface] = useState<ChartSurface | null>(null);

  useEffect(() => {
    const container = chartContainer.current;
    if (!container) return undefined;
    const created = createSurface(container);
    setSurface(created);
    return () => {
      created.dispose();
      setSurface(null);
    };
  }, [chartContainer, createSurface]);

  return surface;
}

interface PriceChartProperties {
  readonly candles: Candle[];
  readonly series: IndicatorSeries[];
  readonly priceScale: number;
  readonly onCrosshair: (time: string | null) => void;
}

export function PriceChart({ candles, series, priceScale, onCrosshair }: PriceChartProperties) {
  const chartContainer = useRef<HTMLDivElement>(null);
  const surface = useChartSurface(chartContainer);
  const { theme } = useTheme();

  useEffect(() => {
    surface?.setPalette(readChartPalette(document.documentElement));
  }, [surface, theme]);

  useEffect(() => {
    surface?.setPriceScale(priceScale);
  }, [surface, priceScale]);
  useEffect(() => {
    surface?.setCandles(candles);
  }, [surface, candles]);
  useEffect(() => {
    surface?.setIndicators(series);
  }, [surface, series]);
  useEffect(() => surface?.onCrosshair(onCrosshair), [surface, onCrosshair]);

  return <div ref={chartContainer} className="h-[420px] w-full lg:h-[calc(100vh-300px)] lg:min-h-[480px]" />;
}
