import {
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type SeriesType,
} from "lightweight-charts";
import { paneFor, type Candle, type IndicatorSeries, type Pane } from "../chart-data";
import { createPriceFormatter, formatNumber } from "../lib/format-number";
import type { ChartPalette } from "./chart-palette";
import { fromChartTime, isIntradayTime, toChartTime } from "./chart-time";
import type { ChartSurface, OverlayDrawing, OverlayLine } from "./surface";
import type { DrawingLayer } from "./drawing-layer";
import { createLcdDrawingLayer } from "./lcd-drawing-layer";

const PRICE_PANE_INDEX = 0;
const VOLUME_PANE_INDEX = 1;
const FIRST_OWN_PANE_INDEX = 2;
const VOLUME_ALPHA = "80";
const DEFAULT_PALETTE: ChartPalette = {
  background: "#ffffff",
  text: "#57627a",
  grid: "#d5dbe7",
  up: "#0a7a48",
  down: "#c5222f",
};
const FALLBACK_LINE_COLOR = "#2563eb";
const LINE_COLORS = [FALLBACK_LINE_COLOR, "#f59e0b", "#9333ea", "#0891b2", "#db2777", "#65a30d", "#ea580c"];
const DECIMAL_BASE = 10;
// Indicators and volume share the ≤2-decimal format; only candles follow the instrument's priceScale.
const VALUE_FORMAT = { type: "custom", formatter: formatNumber } as const;
const OVERLAY_COLORS: Record<OverlayLine["tone"], string> = {
  cost: "#2563eb", buy: "#0a7a48", sell: "#c5222f",
  stop: "#ea580c", take: "#0891b2", liquidation: "#c5222f",
};
const OCO_COLOR = "#0d9488";

function candlePriceFormat(priceScale: number) {
  return { type: "custom", formatter: createPriceFormatter(priceScale), minMove: DECIMAL_BASE ** -priceScale } as const;
}

// MACD histogram reads better as bars around zero than as a third line.
const HISTOGRAM_OUTPUTS = new Set(["hist"]);
function paneIndexFor(pane: Pane, ownPaneOrdinal: number): number {
  if (pane === "price") return PRICE_PANE_INDEX;
  if (pane === "volume") return VOLUME_PANE_INDEX;
  return FIRST_OWN_PANE_INDEX + ownPaneOrdinal;
}

function addOutputSeries(chart: IChartApi, output: { name: string; color: string; paneIndex: number }) {
  if (HISTOGRAM_OUTPUTS.has(output.name)) {
    return chart.addSeries(
      HistogramSeries,
      { color: output.color, priceLineVisible: false, priceFormat: VALUE_FORMAT },
      output.paneIndex,
    );
  }
  return chart.addSeries(
    LineSeries,
    { color: output.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, priceFormat: VALUE_FORMAT },
    output.paneIndex,
  );
}

function drawIndicators(chart: IChartApi, indicators: readonly IndicatorSeries[]): ISeriesApi<SeriesType>[] {
  const drawn: ISeriesApi<SeriesType>[] = [];
  let ownPaneOrdinal = 0;
  for (const indicator of indicators) {
    const pane = paneFor(indicator.id);
    const paneIndex = paneIndexFor(pane, ownPaneOrdinal);
    if (pane === "own") ownPaneOrdinal += 1;
    for (const [name, points] of Object.entries(indicator.outputs)) {
      const color = LINE_COLORS[drawn.length % LINE_COLORS.length] ?? FALLBACK_LINE_COLOR;
      const series = addOutputSeries(chart, { name, color, paneIndex });
      series.setData(points.map((point) => ({ time: toChartTime(point.time), value: point.value })));
      drawn.push(series);
    }
  }
  return drawn;
}

function candleColors(palette: ChartPalette) {
  return { upColor: palette.up, downColor: palette.down, wickUpColor: palette.up, wickDownColor: palette.down };
}

function chartColors(palette: ChartPalette) {
  return {
    layout: {
      background: { type: ColorType.Solid, color: palette.background },
      textColor: palette.text,
      fontFamily: "'Archivo Variable', system-ui, sans-serif",
      panes: { separatorColor: palette.grid },
    },
    grid: { vertLines: { color: palette.grid }, horzLines: { color: palette.grid } },
    rightPriceScale: { borderColor: palette.grid },
    timeScale: { borderColor: palette.grid },
  };
}

function volumeBars(candles: readonly Candle[], palette: ChartPalette) {
  return candles.map(({ time, open, close, volume }) => ({
    time: toChartTime(time),
    value: volume,
    color: `${close >= open ? palette.up : palette.down}${VOLUME_ALPHA}`,
  }));
}

function overlayMarkers(overlay: OverlayDrawing, palette: ChartPalette) {
  return overlay.markers.map((marker) => ({
    time: toChartTime(marker.time),
    position: marker.position === "axis" ? "inBar" as const : marker.position === "above" ? "aboveBar" as const : "belowBar" as const,
    shape: marker.shape,
    color: marker.shape === "arrowUp" ? palette.up : marker.shape === "arrowDown" ? palette.down : palette.text,
    text: marker.text,
  }));
}

function addPriceSeries(chart: IChartApi) {
  const candleSeries = chart.addSeries(
    CandlestickSeries,
    {
      ...candleColors(DEFAULT_PALETTE),
      borderVisible: false,
      priceFormat: candlePriceFormat(0),
    },
    PRICE_PANE_INDEX,
  );
  const volumeSeries = chart.addSeries(
    HistogramSeries,
    { priceLineVisible: false, priceFormat: VALUE_FORMAT },
    VOLUME_PANE_INDEX,
  );
  return { candleSeries, volumeSeries };
}

/** Lightweight Charts v5 implementation of ChartSurface: candles in pane 0, volume in pane 1. */
// eslint-disable-next-line max-lines-per-function -- This adapter owns one chart and its subscriptions through disposal.
export function createLightweightSurface(container: HTMLElement): ChartSurface {
  // No chart-wide localization.priceFormatter: it would override every series' priceFormat.
  const chart = createChart(container, {
    autoSize: true,
    localization: { locale: "vi-VN" },
    ...chartColors(DEFAULT_PALETTE),
  });
  const { candleSeries, volumeSeries } = addPriceSeries(chart);
  let indicatorSeries: ISeriesApi<SeriesType>[] = [];
  let drawnCandles: readonly Candle[] = [];
  let palette = DEFAULT_PALETTE;
  let drawnOverlay: OverlayDrawing = { lines: [], markers: [] };
  let drawingLayer: DrawingLayer | undefined;
  const priceLines = new Map<string, IPriceLine>();
  const seriesMarkers = createSeriesMarkers(candleSeries);
  const viewportListeners = new Set<() => void>();
  const notifyViewport = () => { for (const listener of viewportListeners) listener(); };
  chart.timeScale().subscribeVisibleLogicalRangeChange(notifyViewport);
  const resizeObserver = new ResizeObserver(notifyViewport);
  resizeObserver.observe(container);

  return {
    setPalette(next: ChartPalette) {
      palette = next;
      chart.applyOptions(chartColors(next));
      candleSeries.applyOptions(candleColors(next));
      volumeSeries.setData(volumeBars(drawnCandles, next));
      seriesMarkers.setMarkers(overlayMarkers(drawnOverlay, next));
    },
    setPriceScale(priceScale: number) {
      candleSeries.applyOptions({ priceFormat: candlePriceFormat(priceScale) });
    },
    setCandles(candles: Candle[]) {
      chart.applyOptions({ timeScale: { timeVisible: isIntradayTime(candles[0]?.time ?? ""), secondsVisible: false } });
      candleSeries.setData(candles.map(({ time, open, high, low, close }) => ({ time: toChartTime(time), open, high, low, close })));
      drawnCandles = candles;
      volumeSeries.setData(volumeBars(candles, palette));
    },
    setIndicators(series: IndicatorSeries[]) {
      for (const drawnSeries of indicatorSeries) chart.removeSeries(drawnSeries);
      indicatorSeries = drawIndicators(chart, series);
    },
    setOverlay(overlay: OverlayDrawing) {
      drawnOverlay = overlay;
      for (const priceLine of priceLines.values()) candleSeries.removePriceLine(priceLine);
      priceLines.clear();
      for (const line of overlay.lines) {
        priceLines.set(line.id, candleSeries.createPriceLine({
          price: line.price, color: line.ocoGroupId ? OCO_COLOR : OVERLAY_COLORS[line.tone],
          lineStyle: line.style === "dashed" ? LineStyle.Dashed : LineStyle.Solid,
          axisLabelVisible: true, title: line.label,
        }));
      }
      seriesMarkers.setMarkers(overlayMarkers(overlay, palette));
      notifyViewport();
    },
    priceToY(price: number) { return candleSeries.priceToCoordinate(price); },
    yToPrice(y: number) { return candleSeries.coordinateToPrice(y); },
    onViewportChange(listener) {
      viewportListeners.add(listener);
      return () => { viewportListeners.delete(listener); };
    },
    attachDrawingLayer(create = createLcdDrawingLayer) {
      drawingLayer ??= create(chart, candleSeries);
      return drawingLayer;
    },
    onCrosshair(listener) {
      const handleMove = (event: MouseEventParams) =>
        listener(event.time === undefined ? null : fromChartTime(event.time));
      chart.subscribeCrosshairMove(handleMove);
      return () => chart.unsubscribeCrosshairMove(handleMove);
    },
    dispose() {
      drawingLayer?.dispose();
      resizeObserver.disconnect();
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(notifyViewport);
      chart.remove();
    },
  };
}
