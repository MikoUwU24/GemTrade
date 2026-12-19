import { useEffect, useRef, useState, type RefObject } from "react";
import type { ChartSurface, OverlayDrawing } from "../../chart/surface";
import { readChartPalette } from "../../chart/chart-palette";
import { useChartSurfaceFactory } from "../../chart/surface-context";
import { toHeikinAshi, type Candle, type IndicatorSeries } from "../../chart-data";
import { MARKET_TIME_ZONE, type ChartType, type Drawing, type OrderSide, type TickTable } from "@gemtrade/contracts";
import { useTheme } from "../../theme/theme-context";
import { OrderLineHandles } from "./overlay/OrderLineHandles";
import { DrawingToolbar } from "./layout/DrawingToolbar";
import { AdjustedDrawingBadges } from "./layout/AdjustedDrawingBadges";
import { useDrawingControls } from "./layout/use-drawing-controls";
import type { LayoutUpdate } from "./layout/use-chart-layout";
import type { CompareCandles } from "../../chart-data/compare";
import { useCompareRendering } from "./use-compare-rendering";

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
  readonly overlay: OverlayDrawing;
  readonly pendingIds: readonly string[];
  readonly conditionalOrders: readonly { readonly id: string; readonly ocoGroupId: string | null; readonly side: OrderSide }[];
  readonly onCancelOrder: (id: string) => void;
  readonly onCancelConditional: (id: string) => void;
  readonly replaceableIds: readonly string[];
  readonly tickTable: TickTable | undefined;
  readonly onReplaceOrder: (id: string, price: number) => Promise<void>;
  readonly onReplaceConditional: (id: string, price: number) => Promise<void>;
  readonly drawings: readonly Drawing[];
  readonly chartType: ChartType;
  readonly updateLayout: LayoutUpdate;
  readonly layoutReady: boolean;
  readonly adjustedSince: Readonly<Record<string, string>>;
  readonly symbol: string;
  readonly comparison: readonly CompareCandles[];
  readonly timeZone?: string | undefined;
}

export function PriceChart({ candles, series, priceScale, onCrosshair, overlay, pendingIds, conditionalOrders,
  onCancelOrder, onCancelConditional, replaceableIds, tickTable, onReplaceOrder, onReplaceConditional,
  drawings, updateLayout, chartType, symbol, comparison, layoutReady, adjustedSince,
  timeZone = MARKET_TIME_ZONE.vn }: PriceChartProperties) {
  const chartContainer = useRef<HTMLDivElement>(null);
  const surface = useChartSurface(chartContainer);
  const { theme } = useTheme();
  const drawingLayer = useDrawingControls(surface, { drawings, update: updateLayout, ready: layoutReady });

  useEffect(() => {
    surface?.setPalette(readChartPalette(document.documentElement));
  }, [surface, theme]);

  useEffect(() => {
    surface?.setPriceScale(priceScale);
  }, [surface, priceScale]);
  useEffect(() => {
    surface?.setTimeZone?.(timeZone);
  }, [surface, timeZone]);
  useEffect(() => {
    surface?.setChartType(chartType);
    surface?.setCandles(chartType === "heikin_ashi" ? toHeikinAshi(candles) : candles);
  }, [surface, candles, chartType]);
  useEffect(() => {
    surface?.setIndicators(series);
  }, [surface, series]);
  useEffect(() => surface?.onCrosshair(onCrosshair), [surface, onCrosshair]);
  useEffect(() => surface?.setOverlay(overlay), [surface, overlay]);
  useCompareRendering(surface, { symbol, candles }, comparison);

  return <>
    {drawingLayer && layoutReady && <DrawingToolbar layer={drawingLayer} drawingCount={drawings.length} />}
    <div className="relative">
      <div ref={chartContainer} className="h-[420px] w-full lg:h-[calc(100vh-300px)] lg:min-h-[480px]" />
      {surface && <AdjustedDrawingBadges surface={surface} candles={candles} drawings={drawings} adjustedSince={adjustedSince} timeZone={timeZone} />}
      {surface && <OrderLineHandles surface={surface} lines={overlay.lines} pendingIds={pendingIds} conditionalOrders={conditionalOrders}
        onCancelOrder={onCancelOrder} onCancelConditional={onCancelConditional} replaceableIds={replaceableIds}
        tickTable={tickTable} priceScale={priceScale} onReplaceOrder={onReplaceOrder} onReplaceConditional={onReplaceConditional} />}
    </div>
  </>;
}
