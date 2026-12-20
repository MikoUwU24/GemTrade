import { MARKET_TIME_ZONE, type ChartType } from "@gemtrade/contracts";
import {
  AreaSeries,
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
import type { CompareSeries } from "../chart-data/compare";
import { createPriceFormatter, formatNumber } from "../lib/format-number";
import type { ChartPalette } from "./chart-palette";
import { fromChartTime, isIntradayTime, toChartTime } from "./chart-time";
import type { ChartSurface, OverlayDrawing, OverlayLine } from "./surface";
import { createAttachedDrawingLayer } from "./attached-drawing-layer";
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
const COMPARE_COLORS = ["#64748b", "#2563eb", "#9333ea", "#ea580c"];
const PERCENT_FORMAT = new Intl.NumberFormat("vi-VN", { style: "percent", maximumFractionDigits: 2 });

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

function drawIndicators(
  chart: IChartApi,
  indicators: readonly IndicatorSeries[],
  timeZone: string,
): ISeriesApi<SeriesType>[] {
  const drawn: ISeriesApi<SeriesType>[] = [];
  let ownPaneOrdinal = 0;
  for (const indicator of indicators) {
    const pane = paneFor(indicator.id);
    const paneIndex = paneIndexFor(pane, ownPaneOrdinal);
    if (pane === "own") ownPaneOrdinal += 1;
    for (const [name, points] of Object.entries(indicator.outputs)) {
      const color = LINE_COLORS[drawn.length % LINE_COLORS.length] ?? FALLBACK_LINE_COLOR;
      const series = addOutputSeries(chart, { name, color, paneIndex });
      series.setData(points.map((point) => ({ time: toChartTime(point.time, timeZone), value: point.value })));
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

function volumeBars(candles: readonly Candle[], palette: ChartPalette, timeZone: string) {
  return candles.map(({ time, open, close, volume }) => ({
    time: toChartTime(time, timeZone),
    value: volume,
    color: `${close >= open ? palette.up : palette.down}${VOLUME_ALPHA}`,
  }));
}

function overlayMarkers(overlay: OverlayDrawing, palette: ChartPalette, timeZone: string) {
  return overlay.markers.map((marker) => ({
    time: toChartTime(marker.time, timeZone),
    position: marker.position === "axis" ? "inBar" as const : marker.position === "above" ? "aboveBar" as const : "belowBar" as const,
    shape: marker.shape,
    color: marker.shape === "arrowUp" ? palette.up : marker.shape === "arrowDown" ? palette.down : palette.text,
    text: marker.text,
  }));
}

function addVolumeSeries(chart: IChartApi) {
  return chart.addSeries(
    HistogramSeries,
    { priceLineVisible: false, priceFormat: VALUE_FORMAT },
    VOLUME_PANE_INDEX,
  );
}

function mainColors(palette: ChartPalette) {
  return {
    ...candleColors(palette),
    lineColor: palette.up, color: palette.up,
    topColor: `${palette.up}55`, bottomColor: `${palette.up}00`,
  };
}

function addMainSeries(chart: IChartApi, type: ChartType, priceFormat: ReturnType<typeof candlePriceFormat>) {
  if (type === "line") return chart.addSeries(LineSeries, { priceFormat }, PRICE_PANE_INDEX);
  if (type === "area") return chart.addSeries(AreaSeries, { priceFormat }, PRICE_PANE_INDEX);
  return chart.addSeries(CandlestickSeries, { priceFormat, borderVisible: false }, PRICE_PANE_INDEX);
}

function mainData(candles: readonly Candle[], timeZone: string) {
  return candles.map(({ time, open, high, low, close }) => ({
    time: toChartTime(time, timeZone),
    open,
    high,
    low,
    close,
    value: close,
  }));
}

function createCompareRenderer(chart: IChartApi, getTimeZone: () => string) {
  const current = new Map<string, ISeriesApi<"Line">>();
  return (series: readonly CompareSeries[]) => {
    const next = new Set(series.map(({ symbol }) => symbol));
    for (const [symbol, line] of current) {
      if (next.has(symbol)) continue;
      chart.removeSeries(line);
      current.delete(symbol);
    }
    const visible = series.length > 0;
    if (chart.priceScale("left", PRICE_PANE_INDEX).options().visible !== visible) {
      chart.priceScale("left", PRICE_PANE_INDEX).applyOptions({ visible });
    }
    const timeZone = getTimeZone();
    for (const [index, { symbol, points }] of series.entries()) {
      const color = COMPARE_COLORS[index] ?? FALLBACK_LINE_COLOR;
      const line = current.get(symbol) ?? chart.addSeries(LineSeries, {
        priceScaleId: "left", title: symbol, priceLineVisible: false, lineWidth: 1,
        priceFormat: { type: "custom", formatter: PERCENT_FORMAT.format },
      }, PRICE_PANE_INDEX);
      line.applyOptions({ color });
      line.setData(points.map(({ time, value }) => ({ time: toChartTime(time, timeZone), value })));
      current.set(symbol, line);
    }
  };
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
  let chartType: ChartType = "candle";
  let timeZone: string = MARKET_TIME_ZONE.vn;
  let priceFormat = candlePriceFormat(0);
  let mainSeries = addMainSeries(chart, chartType, priceFormat);
  const volumeSeries = addVolumeSeries(chart);
  const renderCompare = createCompareRenderer(chart, () => timeZone);
  let indicatorSeries: ISeriesApi<SeriesType>[] = [];
  let drawnIndicators: readonly IndicatorSeries[] = [];
  let drawnCandles: readonly Candle[] = [];
  let palette = DEFAULT_PALETTE;
  let drawnOverlay: OverlayDrawing = { lines: [], markers: [] };
  let drawingLayer: ReturnType<typeof createAttachedDrawingLayer> | undefined;
  const priceLines = new Map<string, IPriceLine>();
  let seriesMarkers = createSeriesMarkers(mainSeries);
  const viewportListeners = new Set<() => void>();
  const runViewportListeners = () => { for (const listener of viewportListeners) listener(); };
  let settledFrame: number | null = null;
  // The chart rescales prices and panes in its next frame, so coordinates read now can be stale: notify again after it.
  const notifyViewport = () => {
    runViewportListeners();
    settledFrame ??= requestAnimationFrame(() => {
      settledFrame = null;
      runViewportListeners();
    });
  };
  chart.timeScale().subscribeVisibleLogicalRangeChange(notifyViewport);
  const resizeObserver = new ResizeObserver(notifyViewport);
  resizeObserver.observe(container);

  function paintOverlay() {
    for (const priceLine of priceLines.values()) mainSeries.removePriceLine(priceLine);
    priceLines.clear();
    for (const line of drawnOverlay.lines) {
      priceLines.set(line.id, mainSeries.createPriceLine({
        price: line.price, color: line.ocoGroupId ? OCO_COLOR : OVERLAY_COLORS[line.tone],
        lineStyle: line.style === "dashed" ? LineStyle.Dashed : LineStyle.Solid,
        axisLabelVisible: true, title: line.label,
      }));
    }
    seriesMarkers.setMarkers(overlayMarkers(drawnOverlay, palette, timeZone));
    notifyViewport();
  }

  return {
    setCompare: renderCompare,
    firstVisibleTime() {
      const visible = chart.timeScale().getVisibleRange();
      return visible ? fromChartTime(visible.from, timeZone) : null;
    },
    setPalette(next: ChartPalette) {
      palette = next;
      chart.applyOptions(chartColors(next));
      mainSeries.applyOptions(mainColors(next));
      volumeSeries.setData(volumeBars(drawnCandles, next, timeZone));
      seriesMarkers.setMarkers(overlayMarkers(drawnOverlay, next, timeZone));
    },
    setPriceScale(priceScale: number) {
      priceFormat = candlePriceFormat(priceScale);
      mainSeries.applyOptions({ priceFormat });
    },
    setTimeZone(next: string) {
      if (timeZone === next) return;
      timeZone = next;
      drawingLayer?.port.setTimeZone?.(next);
      mainSeries.setData(mainData(drawnCandles, timeZone));
      volumeSeries.setData(volumeBars(drawnCandles, palette, timeZone));
      for (const drawnSeries of indicatorSeries) chart.removeSeries(drawnSeries);
      indicatorSeries = drawIndicators(chart, drawnIndicators, timeZone);
      paintOverlay();
    },
    setChartType(next: ChartType) {
      if (chartType === next) return;
      chartType = next;
      const old = mainSeries;
      mainSeries = addMainSeries(chart, next, priceFormat);
      mainSeries.applyOptions(mainColors(palette));
      mainSeries.setData(mainData(drawnCandles, timeZone));
      drawingLayer?.reattach(mainSeries);
      seriesMarkers.detach();
      chart.removeSeries(old);
      priceLines.clear();
      seriesMarkers = createSeriesMarkers(mainSeries);
      paintOverlay();
    },
    setCandles(candles: Candle[]) {
      chart.applyOptions({ timeScale: { timeVisible: isIntradayTime(candles[0]?.time ?? ""), secondsVisible: false } });
      mainSeries.setData(mainData(candles, timeZone));
      drawnCandles = candles;
      volumeSeries.setData(volumeBars(candles, palette, timeZone));
      drawingLayer?.refreshProjection();
      notifyViewport();
    },
    setIndicators(series: IndicatorSeries[]) {
      drawnIndicators = series;
      for (const drawnSeries of indicatorSeries) chart.removeSeries(drawnSeries);
      indicatorSeries = drawIndicators(chart, series, timeZone);
      notifyViewport();
    },
    setOverlay(overlay: OverlayDrawing) {
      drawnOverlay = overlay;
      paintOverlay();
    },
    priceToY(price: number) { return mainSeries.priceToCoordinate(price); },
    timeToX(time: string) {
      const position = chart.timeScale().timeToCoordinate(toChartTime(time, timeZone));
      return position === null ? null : position + chart.priceScale("left", PRICE_PANE_INDEX).width();
    },
    yToPrice(y: number) { return mainSeries.coordinateToPrice(y); },
    onViewportChange(listener) {
      viewportListeners.add(listener);
      return () => { viewportListeners.delete(listener); };
    },
    attachDrawingLayer(create = createLcdDrawingLayer) {
      drawingLayer ??= createAttachedDrawingLayer({
        chart, series: mainSeries, candleKeys: () => drawnCandles.map((candle) => candle.time),
      }, create);
      drawingLayer.port.setTimeZone?.(timeZone);
      return drawingLayer.port;
    },
    onCrosshair(listener) {
      const handleMove = (event: MouseEventParams) =>
        listener(event.time === undefined ? null : fromChartTime(event.time, timeZone));
      chart.subscribeCrosshairMove(handleMove);
      return () => chart.unsubscribeCrosshairMove(handleMove);
    },
    dispose() {
      drawingLayer?.port.dispose();
      resizeObserver.disconnect();
      if (settledFrame !== null) cancelAnimationFrame(settledFrame);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(notifyViewport);
      chart.remove();
    },
  };
}
