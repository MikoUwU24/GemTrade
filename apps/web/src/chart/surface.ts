import type { Candle, IndicatorSeries } from "../chart-data";

/** Rendering port for the symbol chart; the real one wraps Lightweight Charts, tests inject a fake. */
export interface ChartSurface {
  setCandles(candles: Candle[]): void;
  setIndicators(series: IndicatorSeries[]): void;
  /** Reports the hovered bar time (`YYYY-MM-DD`) or null when the cursor leaves; returns an unsubscribe. */
  onCrosshair(listener: (time: string | null) => void): () => void;
  dispose(): void;
}

export type ChartSurfaceFactory = (container: HTMLElement) => ChartSurface;
