import type { ChartType } from "@gemtrade/contracts";
import type { Candle, IndicatorSeries } from "../chart-data";
import type { CompareSeries } from "../chart-data/compare";
import type { ChartPalette } from "./chart-palette";
import type { DrawingLayer, DrawingLayerFactory } from "./drawing-layer";

export interface OverlayLine {
  readonly id: string;
  readonly price: number;
  readonly label: string;
  readonly style: "solid" | "dashed";
  readonly tone: "cost" | "buy" | "sell" | "stop" | "take" | "liquidation";
  readonly ocoGroupId?: string | null;
}

export interface OverlayMarker {
  readonly time: string;
  readonly position: "above" | "below" | "axis";
  readonly shape: "arrowUp" | "arrowDown" | "circle";
  readonly text: string;
}

export interface OverlayDrawing {
  readonly lines: readonly OverlayLine[];
  readonly markers: readonly OverlayMarker[];
}

/** Rendering port for the symbol chart; the real one wraps Lightweight Charts, tests inject a fake. */
export interface ChartSurface {
  /** Recolours everything already drawn; called on mount and on every theme switch. */
  setPalette(palette: ChartPalette): void;
  /** Number of decimals prices are shown with on the price axis (the instrument's priceScale). */
  setPriceScale(priceScale: number): void;
  /** Exchange IANA timezone used to map bar timestamps to chart wall-clock time. */
  setTimeZone?(timeZone: string): void;
  setChartType(type: ChartType): void;
  setCompare(series: readonly CompareSeries[]): void;
  firstVisibleTime(): string | null;
  setCandles(candles: Candle[]): void;
  setIndicators(series: IndicatorSeries[]): void;
  setOverlay(overlay: OverlayDrawing): void;
  priceToY(price: number): number | null;
  timeToX(time: string): number | null;
  yToPrice(y: number): number | null;
  onViewportChange(listener: () => void): () => void;
  attachDrawingLayer(create?: DrawingLayerFactory): DrawingLayer;
  /** Reports the hovered bar time (`YYYY-MM-DD`) or null when the cursor leaves; returns an unsubscribe. */
  onCrosshair(listener: (time: string | null) => void): () => void;
  dispose(): void;
}

export type ChartSurfaceFactory = (container: HTMLElement) => ChartSurface;
