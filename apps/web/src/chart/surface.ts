import type { Candle, IndicatorSeries } from "../chart-data";
import type { ChartPalette } from "./chart-palette";

/** Rendering port for the symbol chart; the real one wraps Lightweight Charts, tests inject a fake. */
export interface ChartSurface {
  /** Recolours everything already drawn; called on mount and on every theme switch. */
  setPalette(palette: ChartPalette): void;
  /** Number of decimals prices are shown with on the price axis (the instrument's priceScale). */
  setPriceScale(priceScale: number): void;
  setCandles(candles: Candle[]): void;
  setIndicators(series: IndicatorSeries[]): void;
  /** Reports the hovered bar time (`YYYY-MM-DD`) or null when the cursor leaves; returns an unsubscribe. */
  onCrosshair(listener: (time: string | null) => void): () => void;
  dispose(): void;
}

export type ChartSurfaceFactory = (container: HTMLElement) => ChartSurface;
