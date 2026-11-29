import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ApiError } from "../../api/client";
import type { Candle, IndicatorSeries } from "../../chart-data";
import { SymbolWatchlist } from "../../watchlist/SymbolWatchlist";
import { IndicatorPicker } from "./IndicatorPicker";
import { InstrumentInfo } from "./InstrumentInfo";
import { Legend } from "./Legend";
import { PriceChart } from "./PriceChart";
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
      <h1 className="text-xl font-bold">
        {symbol}
        {exchange && <span className="ml-2 text-sm font-normal text-muted-foreground">{exchange}</span>}
      </h1>
      {name && <p className="text-sm text-muted-foreground">{name}</p>}
    </div>
  );
}

interface ChartPanelProperties {
  readonly candles: Candle[];
  readonly series: IndicatorSeries[];
  readonly priceScale: number;
}

function ChartPanel({ candles, series, priceScale }: ChartPanelProperties) {
  const [hoveredTime, setHoveredTime] = useState<string | null>(null);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <Legend candles={candles} series={series} time={hoveredTime} priceScale={priceScale} />
      <PriceChart candles={candles} series={series} priceScale={priceScale} onCrosshair={setHoveredTime} />
    </div>
  );
}

export function SymbolPage() {
  const { symbol, tf, indicators, setTimeframe, setIndicators } = useSymbolRoute();
  const instrument = useInstrument(symbol);
  const { priced, series, error } = useChartData({
    symbol,
    liveSymbol: instrument?.liveSymbol ?? "",
    tf,
    indicators,
  });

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
    <main className="flex flex-col gap-4 p-4">
      <header className="flex items-center justify-between gap-4">
        <SymbolHeader symbol={symbol} exchange={instrument?.exchange} name={instrument?.name} />
        <div className="flex items-center gap-3">
          <Link to="/trade" search={{ symbol }} className="rounded-md border px-3 py-1 text-sm font-medium hover:bg-accent">
            Đặt lệnh
          </Link>
          <TimeframeToggle value={tf} onChange={setTimeframe} />
        </div>
      </header>
      <InstrumentInfo detail={instrument} />
      {error && (
        <p role="status" className="text-xs text-destructive">
          {STALE_DATA_NOTICE}
        </p>
      )}
      <div className="flex gap-4">
        {priced ? (
          <ChartPanel candles={priced.candles} series={series} priceScale={priced.priceScale} />
        ) : (
          <p className="flex-1">Đang tải…</p>
        )}
        <IndicatorPicker active={indicators} onChange={setIndicators} />
        <SymbolWatchlist symbol={symbol} />
      </div>
    </main>
  );
}
