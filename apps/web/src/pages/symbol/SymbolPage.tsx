import {
  INTERNATIONAL_MARKETS,
  isInternationalMarket,
  MARKET_TIME_ZONE,
  splitMarketSymbol,
  type ChartLayout,
  type ChartOverlay,
  type ChartType,
  type IndicatorParams,
  type InstrumentDetail,
  type Market,
  type QuoteWithFreshness,
  type Timeframe,
} from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError } from "../../api/client";
import type { OverlayDrawing } from "../../chart/surface";
import { barsLimit, formatInd, type Candle, type IndicatorSeries } from "../../chart-data";
import type { CompareCandles } from "../../chart-data/compare";
import { displaySymbolRoot, formatSymbolExchange } from "../../international/exchange-label";
import { canRenderFreshPrice } from "../../international/FreshnessBadge";
import { SourceAttribution } from "../../international/SourceAttribution";
import { DepthLadder } from "../../market/DepthLadder";
import { useCancelConditionalOrder, useCancelOrder, useReplaceConditional, useReplaceOrder, useTradingInfo } from "../../trading/use-trading";
import { replacementBody } from "../../trading/trading-api";
import { NewsDigest } from "../../news/NewsDigest";
import { useSeedQuotes } from "../../market/use-seed-quotes";
import { useQuote } from "../../realtime/use-quote";
import { SymbolWatchlist } from "../../watchlist/SymbolWatchlist";
import { IndicatorPicker } from "./IndicatorPicker";
import { ChartTypeToggle } from "./ChartTypeToggle";
import { ComparePicker } from "./ComparePicker";
import { InstrumentInfo } from "./InstrumentInfo";
import { RelatedNews } from "./RelatedNews";
import { Legend } from "./Legend";
import { PriceChart } from "./PriceChart";
import { LayerToggles } from "./overlay/LayerToggles";
import { useChartLayout } from "./layout/use-chart-layout";
import { conditionalReplaceBody } from "./overlay/conditional-reprice";
import { buildOverlayDrawing } from "./overlay/overlay-render";
import { useChartOverlay } from "./overlay/use-chart-overlay";
import { SymbolBreadcrumb } from "./overview/SymbolBreadcrumb";
import { SymbolOverview } from "./overview/SymbolOverview";
import { useSymbolOverview } from "./overview/use-symbol-overview";
import { QuoteHeader } from "./QuoteHeader";
import { SymbolDetailTabs } from "./tabs/SymbolDetailTabs";
import { TimeframeToggle } from "./TimeframeToggle";
import { useChartData } from "./useChartData";
import { useCompareBars } from "./useCompareBars";
import { useInstrument } from "./useInstrument";
import { useSymbolRoute } from "./useSymbolRoute";
import { useSymbolShortcuts } from "./use-symbol-shortcuts";

const STALE_DATA_NOTICE = "Không cập nhật được dữ liệu mới, đang hiển thị dữ liệu cũ.";
const EMPTY_OVERLAY: OverlayDrawing = { lines: [], markers: [] };

function errorMessage(error: Error, symbol: string): string {
  const isUnknownSymbol = error instanceof ApiError && error.code === "INSTRUMENT_NOT_FOUND";
  return isUnknownSymbol ? `Không tìm thấy mã ${symbol}` : "Không tải được dữ liệu, vui lòng thử lại sau.";
}

interface SymbolHeaderProperties {
  readonly symbol: string;
  readonly exchange: string | undefined;
  readonly name: string | null | undefined;
  readonly market: Market;
}

function SymbolHeader({ symbol, exchange, name, market }: SymbolHeaderProperties) {
  return (
    <div>
      <h1 className="ticker text-2xl">
        {isInternationalMarket(market) ? (
          exchange ? formatSymbolExchange(symbol, exchange) : displaySymbolRoot(symbol)
        ) : (
          <>
            {symbol}
            {exchange && <span className="ml-2 text-sm font-normal text-muted-foreground">{exchange}</span>}
          </>
        )}
      </h1>
      {name && <p className="text-sm text-muted-foreground">{name}</p>}
    </div>
  );
}

interface SymbolSummaryProperties {
  readonly symbol: string;
  readonly market: Market;
  readonly instrument: InstrumentDetail | undefined;
  readonly quote: QuoteWithFreshness | undefined;
}

function SymbolSummary({ symbol, market, instrument, quote }: SymbolSummaryProperties) {
  const tradeSearch = useMemo(() => ({ symbol }), [symbol]);
  const international = isInternationalMarket(market);
  const showQuoteHeader = quote !== undefined && (international || quote.px > 0);
  const defaultScale = international ? INTERNATIONAL_MARKETS[market].priceScale : 0;
  return (
    <header className="panel flex flex-wrap items-center gap-x-8 gap-y-3 px-4 py-3">
      <SymbolHeader symbol={symbol} exchange={instrument?.exchange} name={instrument?.name} market={market} />
      {showQuoteHeader && (
        <QuoteHeader
          quote={quote}
          priceScale={instrument?.priceScale ?? defaultScale}
          market={market}
        />
      )}
      <div className="ml-auto flex items-center gap-2">
        {!international && (
          <Button asChild variant="outline">
            <Link to="/alerts" search={tradeSearch}>
              Tạo cảnh báo
            </Link>
          </Button>
        )}
        <Button asChild>
          <Link to="/trade" search={tradeSearch}>
            Đặt lệnh
          </Link>
        </Button>
      </div>
    </header>
  );
}

function DepthPanel({
  quote,
  priceScale,
  market,
}: {
  readonly quote: QuoteWithFreshness | undefined;
  readonly priceScale: number;
  readonly market: Market;
}) {
  const visibleQuote = isInternationalMarket(market) && !canRenderFreshPrice(quote?.freshness) ? undefined : quote;
  return (
    <section aria-label="Sổ lệnh" className="panel">
      <h2 className="border-b px-3 py-2 text-sm font-semibold">Sổ lệnh</h2>
      <DepthLadder quote={visibleQuote} priceScale={priceScale} />
    </section>
  );
}

interface ChartPanelProperties {
  readonly symbol: string;
  readonly market: Market;
  readonly timeZone: string;
  readonly kind: string | undefined;
  readonly priced: { readonly candles: Candle[]; readonly priceScale: number } | undefined;
  readonly series: IndicatorSeries[];
  readonly chartLayout: ReturnType<typeof useChartLayout>;
  readonly comparison: readonly CompareCandles[];
}

function replaceableLineIds(overlay: ChartOverlay | undefined): string[] {
  if (!overlay) return [];
  return [
    ...overlay.pendingOrders.filter((order) => order.replaceable).map((order) => order.id),
    ...overlay.conditionalOrders.map((order) => order.id),
  ];
}

function ChartLayoutControls({ chartLayout }: { readonly chartLayout: ReturnType<typeof useChartLayout> }) {
  const { layout, loadFailed, ready, retry, update } = chartLayout;
  const setLayers = useCallback((next: ChartLayout["layers"]) => update((previous) => ({ ...previous, layers: next })), [update]);
  const retryLayout = useCallback(() => { void retry(); }, [retry]);
  if (ready) return <LayerToggles layers={layout.layers} onChange={setLayers} />;
  if (loadFailed) return <p role="status" className="text-xs">Không tải được bố cục. <button type="button" className="underline" onClick={retryLayout}>Thử lại</button></p>;
  return <p role="status" className="text-xs">Đang tải bố cục…</p>;
}

function ChartPanel({ symbol, market, timeZone, kind, priced, series, chartLayout, comparison }: ChartPanelProperties) {
  const [hoveredTime, setHoveredTime] = useState<string | null>(null);
  const { layout, update, adjustedSince, ready } = chartLayout;
  const { layers, drawings } = layout;
  const { overlay, accountId } = useChartOverlay(symbol, kind);
  const cancelOrder = useCancelOrder(accountId ?? "");
  const cancelConditional = useCancelConditionalOrder(accountId ?? "");
  const replaceBase = useReplaceOrder(accountId ?? "");
  const replaceConditional = useReplaceConditional(accountId ?? "");
  const tradingInfo = useTradingInfo(accountId ? symbol : undefined);
  const { mutate: cancelBaseOrder } = cancelOrder;
  const { mutate: cancelConditionalOrder } = cancelConditional;
  const handleCancelOrder = useCallback((id: string) => { if (accountId) cancelBaseOrder(id); }, [accountId, cancelBaseOrder]);
  const handleCancelConditional = useCallback((id: string) => { if (accountId) cancelConditionalOrder(id); }, [accountId, cancelConditionalOrder]);
  const { mutateAsync: replaceBaseAsync } = replaceBase;
  const { mutateAsync: replaceConditionalAsync } = replaceConditional;
  const handleReplaceOrder = useCallback(async (id: string, price: number) => {
    await replaceBaseAsync({ orderId: id, body: replacementBody(price) });
  }, [replaceBaseAsync]);
  const handleReplaceConditional = useCallback(async (id: string, price: number) => {
    const body = conditionalReplaceBody(overlay, id, price);
    await replaceConditionalAsync({ conditionalOrderId: id, body });
  }, [overlay, replaceConditionalAsync]);
  const drawing = useMemo(
    () => overlay && priced ? buildOverlayDrawing({ overlay, layers, candles: priced.candles, priceScale: priced.priceScale }) : EMPTY_OVERLAY,
    [overlay, layers, priced],
  );
  if (!priced) return <p className="p-4 text-sm text-muted-foreground">Đang tải…</p>;
  const { candles, priceScale } = priced;
  return (
    <div className="flex min-w-0 flex-col gap-2 p-2">
      <Legend candles={candles} series={series} time={hoveredTime} priceScale={priceScale} market={market} timeZone={timeZone} />
      <ChartLayoutControls chartLayout={chartLayout} />
      <PriceChart candles={candles} series={series} priceScale={priceScale} onCrosshair={setHoveredTime}
        drawings={drawings} updateLayout={update} chartType={layout.chartType} layoutReady={ready}
        adjustedSince={adjustedSince}
        symbol={symbol} comparison={comparison} timeZone={timeZone}
        overlay={drawing} pendingIds={overlay?.pendingOrders.map((order) => order.id) ?? []}
        conditionalOrders={overlay?.conditionalOrders ?? []}
        onCancelOrder={handleCancelOrder}
        onCancelConditional={handleCancelConditional}
        replaceableIds={replaceableLineIds(overlay)}
        tickTable={tradingInfo.data?.tickSizes}
        onReplaceOrder={handleReplaceOrder}
        onReplaceConditional={handleReplaceConditional} />
    </div>
  );
}

function useDelayedTimeframeGuard(
  tf: Timeframe,
  isDelayed: boolean,
  setTimeframe: (next: Timeframe) => unknown,
): { readonly effectiveTf: Timeframe; readonly handleTimeframeChange: (next: Timeframe) => void } {
  const unsupported = isDelayed && (tf === "1m" || tf === "5m");
  const effectiveTf: Timeframe = unsupported ? "15m" : tf;
  useEffect(() => {
    if (unsupported) void setTimeframe("15m");
  }, [unsupported, setTimeframe]);
  const handleTimeframeChange = useCallback(
    (next: Timeframe) => {
      if (isDelayed && (next === "1m" || next === "5m")) return;
      void setTimeframe(next);
    },
    [isDelayed, setTimeframe],
  );
  return { effectiveTf, handleTimeframeChange };
}

function useSymbolLayoutRoute(isDelayed: boolean) {
  const { symbol, tf, indicators, setTimeframe, setIndicators, hasIndicators, restoreIndicators } = useSymbolRoute();
  const { effectiveTf, handleTimeframeChange } = useDelayedTimeframeGuard(tf, isDelayed, setTimeframe);
  const chartLayout = useChartLayout(symbol);
  const { layout, update } = chartLayout;
  useEffect(() => {
    if (!hasIndicators && layout.indicators) void restoreIndicators(layout.indicators);
  }, [hasIndicators, layout.indicators, restoreIndicators]);
  const changeIndicators = useCallback((next: readonly IndicatorParams[]) => {
    update((previous) => ({ ...previous, indicators: formatInd(next) }));
    void setIndicators(next);
  }, [setIndicators, update]);
  const changeChartType = useCallback((chartType: ChartType) => update((previous) => ({ ...previous, chartType })), [update]);
  const changeCompare = useCallback((compare: string[]) => update((previous) => ({ ...previous, compare })), [update]);
  useSymbolShortcuts(symbol, handleTimeframeChange);
  return { symbol, tf: effectiveTf, indicators, setTimeframe: handleTimeframeChange, changeIndicators, chartLayout, changeChartType, changeCompare };
}

interface SymbolPageBodyProperties {
  readonly symbol: string;
  readonly market: Market;
  readonly instrument: InstrumentDetail | undefined;
  readonly quote: QuoteWithFreshness | undefined;
  readonly error: Error | null;
  readonly tf: Timeframe;
  readonly setTimeframe: (next: Timeframe) => void;
  readonly chartLayout: ReturnType<typeof useChartLayout>;
  readonly changeChartType: (next: ChartType) => void;
  readonly changeCompare: (next: string[]) => void;
  readonly timeZone: string;
  readonly priced: { readonly candles: Candle[]; readonly priceScale: number } | undefined;
  readonly series: IndicatorSeries[];
  readonly comparison: readonly CompareCandles[];
  readonly indicators: readonly IndicatorParams[];
  readonly changeIndicators: (next: readonly IndicatorParams[]) => void;
}

function SymbolChartSection(props: SymbolPageBodyProperties) {
  const { symbol, market, instrument, quote, tf, setTimeframe, chartLayout, changeChartType, changeCompare, timeZone, priced, series, comparison, indicators, changeIndicators } = props;
  return (
    <div className="flex flex-col gap-3 lg:flex-row">
      <section aria-label="Biểu đồ" data-tour="chart" className="panel min-w-0 flex-1">
        <div className="flex flex-wrap gap-2 overflow-x-auto border-b p-2">
          <TimeframeToggle value={tf} onChange={setTimeframe} priceClass={instrument?.priceClass} />
          {chartLayout.ready && <ChartTypeToggle chartType={chartLayout.layout.chartType} onChange={changeChartType} />}
          {chartLayout.ready && <ComparePicker mainSymbol={symbol} symbols={chartLayout.layout.compare} onChange={changeCompare} />}
        </div>
        <ChartPanel key={symbol} symbol={symbol} market={market} timeZone={timeZone} kind={instrument?.kind} priced={priced} series={series} chartLayout={chartLayout} comparison={comparison} />
      </section>
      <div className="flex flex-col gap-3 lg:w-72 lg:shrink-0">
        <DepthPanel quote={quote} priceScale={instrument?.priceScale ?? 0} market={market} />
        {chartLayout.ready && <IndicatorPicker active={indicators} onChange={changeIndicators} />}
        <SymbolWatchlist symbol={symbol} />
      </div>
    </div>
  );
}

function SymbolNews({ symbol, market }: { readonly symbol: string; readonly market: Market }) {
  if (!isInternationalMarket(market)) return <RelatedNews symbol={symbol} />;
  return <NewsDigest region={INTERNATIONAL_MARKETS[market].newsRegion} symbol={symbol} />;
}

function SymbolPageBody(props: SymbolPageBodyProperties) {
  const { symbol, market, instrument, quote, error } = props;
  const liveSymbol = instrument?.liveSymbol ?? "";
  const { data: overview } = useSymbolOverview(symbol);
  return (
    <main className="flex flex-col gap-3 p-3">
      <SymbolBreadcrumb symbol={symbol} market={market} exchange={instrument?.exchange} sector={overview?.sector} />
      <SymbolSummary symbol={symbol} market={market} instrument={instrument} quote={quote} />
      {isInternationalMarket(market) && <SourceAttribution markets={[market]} />}
      <InstrumentInfo detail={instrument} />
      {error && <p role="status" className="text-xs text-destructive">{STALE_DATA_NOTICE}</p>}
      <SymbolChartSection {...props} />
      {overview && <SymbolOverview overview={overview} />}
      <SymbolDetailTabs symbol={symbol} liveSymbol={liveSymbol} priceScale={instrument?.priceScale ?? 0} quote={quote} />
      <SymbolNews symbol={symbol} market={market} />
    </main>
  );
}

export function SymbolPage() {
  const { symbol: routeSymbol, tf: routeTf } = useSymbolRoute();
  const { instrument, settled: instrumentSettled } = useInstrument(routeSymbol);
  const market: Market = instrument?.market ?? splitMarketSymbol(routeSymbol).market;
  const timeZone = MARKET_TIME_ZONE[market];
  const route = useSymbolLayoutRoute(instrument?.priceClass === "delayed");
  const liveSymbol = instrument?.liveSymbol ?? "";
  const waitingForPriceClass = isInternationalMarket(market) && !instrumentSettled && (routeTf === "1m" || routeTf === "5m");
  const { priced, series, error } = useChartData({
    symbol: route.symbol,
    liveSymbol,
    tf: route.tf,
    indicators: route.indicators,
    timeZone,
    priceClass: instrument?.priceClass,
    enabled: !waitingForPriceClass,
  });
  const comparison = useCompareBars(waitingForPriceClass ? [] : route.chartLayout.layout.compare, route.tf, barsLimit(route.indicators));
  useSeedQuotes(liveSymbol);
  const quote = useQuote(liveSymbol);

  if (error && !priced) {
    return <main className="p-6"><p role="alert" className="text-lg">{errorMessage(error, route.symbol)}</p></main>;
  }

  return (
    <SymbolPageBody
      {...route}
      market={market}
      instrument={instrument}
      quote={quote}
      error={error}
      timeZone={timeZone}
      priced={priced}
      series={series}
      comparison={comparison}
    />
  );
}
