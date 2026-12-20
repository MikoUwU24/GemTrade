import { MARKET_TIME_ZONE, type InternationalMarket, type MarketOverviewResponse, type PeriodKey } from "@gemtrade/contracts";
import { useEffect, useMemo, useRef } from "react";
import { readChartPalette } from "../../chart/chart-palette";
import { useChartSurface } from "../../chart/use-chart-surface";
import { toCandles, type Candle } from "../../chart-data";
import { createScaledPriceFormatter } from "../../lib/format-number";
import { PerformanceStrip } from "../../market/PerformanceStrip";
import { useTheme } from "../../theme/theme-context";
import { useBars } from "../symbol/useBars";

const INDEX_BARS = 260;
const INDEX_PERIODS: readonly PeriodKey[] = ["1D", "1M", "YTD", "1Y"];

function IndexChart(props: { readonly candles: Candle[]; readonly priceScale: number; readonly timeZone: string }) {
  const { candles, priceScale, timeZone } = props;
  const container = useRef<HTMLDivElement>(null);
  const surface = useChartSurface(container);
  const { theme } = useTheme();
  useEffect(() => {
    surface?.setPalette(readChartPalette(document.documentElement));
  }, [surface, theme]);
  useEffect(() => {
    surface?.setTimeZone?.(timeZone);
    surface?.setPriceScale(priceScale);
    surface?.setCandles(candles);
  }, [surface, candles, priceScale, timeZone]);
  return <div ref={container} className="h-72 w-full" />;
}

interface IndexPanelProperties {
  readonly market: InternationalMarket;
  readonly index: NonNullable<MarketOverviewResponse["index"]>;
}

/** Benchmark index: daily candles and its performance; absent when the index has no stored bars. */
export function IndexPanel({ market, index }: IndexPanelProperties) {
  const { symbol, close, priceScale, returns } = index;
  const { data } = useBars({ symbol, tf: "1D", limit: INDEX_BARS });
  const candles = useMemo(() => (data ? toCandles(data.bars, data.priceScale) : undefined), [data]);
  const formatPoints = useMemo(() => createScaledPriceFormatter(priceScale), [priceScale]);
  return (
    <section aria-label="Chỉ số" className="panel flex flex-col gap-3 p-3">
      <p className="flex items-baseline gap-3">
        <span className="ticker">{symbol}</span>
        {close !== null && <span className="figures text-2xl font-semibold">{formatPoints(close)}</span>}
      </p>
      {candles && <IndexChart candles={candles} priceScale={priceScale} timeZone={MARKET_TIME_ZONE[market]} />}
      <PerformanceStrip returns={returns} periods={INDEX_PERIODS} />
    </section>
  );
}
