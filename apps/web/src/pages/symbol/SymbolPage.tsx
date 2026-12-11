import { DEFAULT_CHART_LAYOUT, type ChartOverlay, type InstrumentDetail, type Quote } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError } from "../../api/client";
import type { Candle, IndicatorSeries } from "../../chart-data";
import { DepthLadder } from "../../market/DepthLadder";
import { useCancelConditionalOrder, useCancelOrder, useReplaceConditional, useReplaceOrder, useTradingInfo } from "../../trading/use-trading";
import { useSeedQuotes } from "../../market/use-seed-quotes";
import { useQuote } from "../../realtime/use-quote";
import { SymbolWatchlist } from "../../watchlist/SymbolWatchlist";
import { IndicatorPicker } from "./IndicatorPicker";
import { InstrumentInfo } from "./InstrumentInfo";
import { RelatedNews } from "./RelatedNews";
import { Legend } from "./Legend";
import { PriceChart } from "./PriceChart";
import { LayerToggles } from "./overlay/LayerToggles";
import { buildOverlayDrawing } from "./overlay/overlay-render";
import { useChartOverlay } from "./overlay/use-chart-overlay";
import { QuoteHeader } from "./QuoteHeader";
import { TimeframeToggle } from "./TimeframeToggle";
import { useChartData } from "./useChartData";
import { useInstrument } from "./useInstrument";
import { useSymbolRoute } from "./useSymbolRoute";

const STALE_DATA_NOTICE = "Không cập nhật được dữ liệu mới, đang hiển thị dữ liệu cũ.";

function errorMessage(error: Error, symbol: string): string {
  const isUnknownSymbol = error instanceof ApiError && error.code === "INSTRUMENT_NOT_FOUND";
  return isUnknownSymbol ? `Không tìm thấy mã ${symbol}` : "Không tải được dữ liệu, vui lòng thử lại sau.";
}

interface SymbolHeaderProperties {
  readonly symbol: string;
  readonly exchange: string | undefined;
  readonly name: string | null | undefined;
}

function SymbolHeader({ symbol, exchange, name }: SymbolHeaderProperties) {
  return (
    <div>
      <h1 className="ticker text-2xl">
        {symbol}
        {exchange && <span className="ml-2 text-sm font-normal text-muted-foreground">{exchange}</span>}
      </h1>
      {name && <p className="text-sm text-muted-foreground">{name}</p>}
    </div>
  );
}

interface SymbolSummaryProperties {
  readonly symbol: string;
  readonly instrument: InstrumentDetail | undefined;
  readonly quote: Quote | undefined;
}

function SymbolSummary({ symbol, instrument, quote }: SymbolSummaryProperties) {
  const tradeSearch = useMemo(() => ({ symbol }), [symbol]);
  return (
    <header className="panel flex flex-wrap items-center gap-x-8 gap-y-3 px-4 py-3">
      <SymbolHeader symbol={symbol} exchange={instrument?.exchange} name={instrument?.name} />
      {quote && quote.px > 0 && <QuoteHeader quote={quote} priceScale={instrument?.priceScale ?? 0} />}
      <div className="ml-auto flex items-center gap-2">
        <Button asChild variant="outline">
          <Link to="/alerts" search={tradeSearch}>
            Tạo cảnh báo
          </Link>
        </Button>
        <Button asChild>
          <Link to="/trade" search={tradeSearch}>
            Đặt lệnh
          </Link>
        </Button>
      </div>
    </header>
  );
}

function DepthPanel({ quote, priceScale }: { readonly quote: Quote | undefined; readonly priceScale: number }) {
  return (
    <section aria-label="Sổ lệnh" className="panel">
      <h2 className="border-b px-3 py-2 text-sm font-semibold">Sổ lệnh</h2>
      <DepthLadder quote={quote} priceScale={priceScale} />
    </section>
  );
}

interface ChartPanelProperties {
  readonly symbol: string;
  readonly kind: string | undefined;
  readonly priced: { readonly candles: Candle[]; readonly priceScale: number } | undefined;
  readonly series: IndicatorSeries[];
}

function conditionalReplaceBody(overlay: ChartOverlay | undefined, id: string, price: number) {
  const order = overlay?.conditionalOrders.find((candidate) => candidate.id === id);
  if (!order) return null;
  return order.limitPrice === null ? { triggerPrice: price } :
    { triggerPrice: price, limitPrice: price + order.limitPrice - order.triggerPrice };
}

function replaceableLineIds(overlay: ChartOverlay | undefined, kind: string | undefined): string[] {
  if (kind === "future" || !overlay) return [];
  return [
    ...overlay.pendingOrders.filter((order) => order.replaceable).map((order) => order.id),
    ...overlay.conditionalOrders.map((order) => order.id),
  ];
}

function ChartPanel({ symbol, kind, priced, series }: ChartPanelProperties) {
  const [hoveredTime, setHoveredTime] = useState<string | null>(null);
  const [layers, setLayers] = useState(DEFAULT_CHART_LAYOUT.layers);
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
    await replaceBaseAsync({ orderId: id, body: { limitPrice: price, clientOrderId: crypto.randomUUID() } });
  }, [replaceBaseAsync]);
  const handleReplaceConditional = useCallback(async (id: string, price: number) => {
    const body = conditionalReplaceBody(overlay, id, price);
    if (!body) return;
    await replaceConditionalAsync({ conditionalOrderId: id, body });
  }, [overlay, replaceConditionalAsync]);
  if (!priced) return <p className="p-4 text-sm text-muted-foreground">Đang tải…</p>;
  const { candles, priceScale } = priced;
  const drawing = overlay ? buildOverlayDrawing({ overlay, layers, candles, priceScale }) : { lines: [], markers: [] };
  return (
    <div className="flex min-w-0 flex-col gap-2 p-2">
      <Legend candles={candles} series={series} time={hoveredTime} priceScale={priceScale} />
      <LayerToggles layers={layers} onChange={setLayers} />
      <PriceChart candles={candles} series={series} priceScale={priceScale} onCrosshair={setHoveredTime}
        overlay={drawing} pendingIds={overlay?.pendingOrders.map((order) => order.id) ?? []}
        conditionalOrders={overlay?.conditionalOrders ?? []}
        onCancelOrder={handleCancelOrder}
        onCancelConditional={handleCancelConditional}
        replaceableIds={replaceableLineIds(overlay, kind)}
        tickTable={tradingInfo.data?.tickSizes}
        onReplaceOrder={handleReplaceOrder}
        onReplaceConditional={handleReplaceConditional} />
    </div>
  );
}

export function SymbolPage() {
  const { symbol, tf, indicators, setTimeframe, setIndicators } = useSymbolRoute();
  const instrument = useInstrument(symbol);
  const liveSymbol = instrument?.liveSymbol ?? "";
  const { priced, series, error } = useChartData({
    symbol,
    liveSymbol,
    tf,
    indicators,
  });

  useSeedQuotes(liveSymbol);
  const quote = useQuote(liveSymbol);
  // A failed background refetch keeps the bars already on screen; only a load with nothing to show is fatal.
  if (error && !priced) {
    return (
      <main className="p-6">
        <p role="alert" className="text-lg">
          {errorMessage(error, symbol)}
        </p>
      </main>
    );
  }

  return (
    <main className="flex flex-col gap-3 p-3">
      <SymbolSummary symbol={symbol} instrument={instrument} quote={quote} />
      <InstrumentInfo detail={instrument} />
      {error && (
        <p role="status" className="text-xs text-destructive">
          {STALE_DATA_NOTICE}
        </p>
      )}
      <div className="flex flex-col gap-3 lg:flex-row">
        <section aria-label="Biểu đồ" className="panel min-w-0 flex-1">
          <div className="overflow-x-auto border-b p-2">
            <TimeframeToggle value={tf} onChange={setTimeframe} />
          </div>
          <ChartPanel symbol={symbol} kind={instrument?.kind} priced={priced} series={series} />
        </section>
        <div className="flex flex-col gap-3 lg:w-72 lg:shrink-0">
          <DepthPanel quote={quote} priceScale={instrument?.priceScale ?? 0} />
          <IndicatorPicker active={indicators} onChange={setIndicators} />
          <SymbolWatchlist symbol={symbol} />
        </div>
      </div>
      <RelatedNews symbol={symbol} />
    </main>
  );
}
