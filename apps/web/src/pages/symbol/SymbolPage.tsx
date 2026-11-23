import { useState } from "react";
import { ApiError } from "../../api/client";
import type { Candle, IndicatorSeries } from "../../chart-data";
import { IndicatorPicker } from "./IndicatorPicker";
import { Legend } from "./Legend";
import { PriceChart } from "./PriceChart";
import { TimeframeToggle } from "./TimeframeToggle";
import { useChartData } from "./useChartData";
import { useInstrument } from "./useInstrument";
import { useSymbolRoute } from "./useSymbolRoute";

const NOT_FOUND_STATUS = 404;

function errorMessage(error: Error, symbol: string): string {
  const isNotFound = error instanceof ApiError && error.status === NOT_FOUND_STATUS;
  return isNotFound ? `Không tìm thấy mã ${symbol}` : "Không tải được dữ liệu, vui lòng thử lại sau.";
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
}

function ChartPanel({ candles, series }: ChartPanelProperties) {
  const [hoveredTime, setHoveredTime] = useState<string | null>(null);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <Legend candles={candles} series={series} time={hoveredTime} />
      <PriceChart candles={candles} series={series} onCrosshair={setHoveredTime} />
    </div>
  );
}

export function SymbolPage() {
  const { symbol, tf, indicators, setTimeframe, setIndicators } = useSymbolRoute();
  const instrument = useInstrument(symbol);
  const { candles, series, error } = useChartData({ symbol, tf, indicators });

  if (error) {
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
        <TimeframeToggle value={tf} onChange={setTimeframe} />
      </header>
      <div className="flex gap-4">
        {candles ? <ChartPanel candles={candles} series={series} /> : <p className="flex-1">Đang tải…</p>}
        <IndicatorPicker active={indicators} onChange={setIndicators} />
      </div>
    </main>
  );
}
