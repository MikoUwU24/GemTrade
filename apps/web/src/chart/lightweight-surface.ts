import {
  CandlestickSeries,
  createChart,
  HistogramSeries,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { paneFor, type Candle, type IndicatorSeries, type Pane } from "../chart-data";
import { createPriceFormatter, formatNumber } from "../lib/format-number";
import type { ChartSurface } from "./surface";

const PRICE_PANE_INDEX = 0;
const VOLUME_PANE_INDEX = 1;
const FIRST_OWN_PANE_INDEX = 2;
const DATE_PART_WIDTH = 2;
const MILLISECONDS_PER_SECOND = 1000;
const UP_COLOR = "#16a34a";
const DOWN_COLOR = "#dc2626";
const UP_VOLUME_COLOR = "#16a34a80";
const DOWN_VOLUME_COLOR = "#dc262680";
const LINE_COLORS = ["#2563eb", "#f59e0b", "#9333ea", "#0891b2", "#db2777", "#65a30d", "#ea580c"];
const DECIMAL_BASE = 10;
// Indicators and volume share the ≤2-decimal format; only candles follow the instrument's priceScale.
const VALUE_FORMAT = { type: "custom", formatter: formatNumber } as const;

function candlePriceFormat(priceScale: number) {
  return { type: "custom", formatter: createPriceFormatter(priceScale), minMove: DECIMAL_BASE ** -priceScale } as const;
}

// MACD histogram reads better as bars around zero than as a third line.
const HISTOGRAM_OUTPUTS = new Set(["hist"]);
const DIGITS_PATTERN = /^\d+$/;

function toChartTime(time: string): Time {
  if (DIGITS_PATTERN.test(time)) {
    return Math.floor(Number(time) / MILLISECONDS_PER_SECOND) as UTCTimestamp;
  }
  return time;
}

function fromChartTime(time: Time): string {
  if (typeof time === "string") return time;
  if (typeof time === "number") {
    return String(time * MILLISECONDS_PER_SECOND);
  }
  const pad = (part: number) => String(part).padStart(DATE_PART_WIDTH, "0");
  return `${time.year}-${pad(time.month)}-${pad(time.day)}`;
}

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
      const color = LINE_COLORS[drawn.length % LINE_COLORS.length] ?? UP_COLOR;
      const series = addOutputSeries(chart, { name, color, paneIndex });
      series.setData(points.map((point) => ({ time: toChartTime(point.time), value: point.value })));
      drawn.push(series);
    }
  }
  return drawn;
}

/** Lightweight Charts v5 implementation of ChartSurface: candles in pane 0, volume in pane 1. */
export function createLightweightSurface(container: HTMLElement): ChartSurface {
  // No chart-wide localization.priceFormatter: it would override every series' priceFormat.
  const chart = createChart(container, { autoSize: true, localization: { locale: "vi-VN" } });
  const candleSeries = chart.addSeries(
    CandlestickSeries,
    {
      upColor: UP_COLOR,
      downColor: DOWN_COLOR,
      borderVisible: false,
      wickUpColor: UP_COLOR,
      wickDownColor: DOWN_COLOR,
      priceFormat: candlePriceFormat(0),
    },
    PRICE_PANE_INDEX,
  );
  const volumeSeries = chart.addSeries(
    HistogramSeries,
    { priceLineVisible: false, priceFormat: VALUE_FORMAT },
    VOLUME_PANE_INDEX,
  );
  let indicatorSeries: ISeriesApi<SeriesType>[] = [];

  return {
    setPriceScale(priceScale: number) {
      candleSeries.applyOptions({ priceFormat: candlePriceFormat(priceScale) });
    },
    setCandles(candles: Candle[]) {
      candleSeries.setData(candles.map(({ time, open, high, low, close }) => ({ time: toChartTime(time), open, high, low, close })));
      volumeSeries.setData(
        candles.map(({ time, open, close, volume }) => ({
          time: toChartTime(time),
          value: volume,
          color: close >= open ? UP_VOLUME_COLOR : DOWN_VOLUME_COLOR,
        })),
      );
    },
    setIndicators(series: IndicatorSeries[]) {
      for (const drawnSeries of indicatorSeries) chart.removeSeries(drawnSeries);
      indicatorSeries = drawIndicators(chart, series);
    },
    onCrosshair(listener) {
      const handleMove = (event: MouseEventParams) =>
        listener(event.time === undefined ? null : fromChartTime(event.time));
      chart.subscribeCrosshairMove(handleMove);
      return () => chart.unsubscribeCrosshairMove(handleMove);
    },
    dispose() {
      chart.remove();
    },
  };
}
