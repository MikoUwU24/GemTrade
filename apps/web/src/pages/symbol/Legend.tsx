import { MARKET_TIME_ZONE, type Market } from "@gemtrade/contracts";
import { useMemo } from "react";
import type { Candle, IndicatorSeries } from "../../chart-data";
import { formatLegendTime } from "../../chart/chart-time";
import { createPriceFormatter } from "../../lib/format-number";
import { indicatorLabel } from "./indicator-label";
import { candleAt, formatOptional, MISSING_VALUE, outputValuesAt } from "./legend-values";

interface LegendProperties {
  readonly candles: readonly Candle[];
  readonly series: readonly IndicatorSeries[];
  readonly time: string | null;
  readonly priceScale: number;
  readonly market?: Market | undefined;
  readonly timeZone?: string | undefined;
}

export function Legend({ candles, series, time, priceScale, market, timeZone }: LegendProperties) {
  const formatPrice = useMemo(() => createPriceFormatter(priceScale), [priceScale]);
  const resolvedTimeZone = timeZone ?? MARKET_TIME_ZONE[market ?? "vn"];
  const isUsTimeZone = market === "us" || resolvedTimeZone === MARKET_TIME_ZONE.us;
  const candle = candleAt(candles, time);
  const ohlc = [
    ["O", candle?.open],
    ["H", candle?.high],
    ["L", candle?.low],
    ["C", candle?.close],
  ] as const;

  return (
    <div aria-label="Chú giải" className="flex flex-col gap-0.5 text-xs tabular-nums">
      <p className="flex flex-wrap gap-3">
        <span className="text-muted-foreground">
          {candle === undefined ? MISSING_VALUE : formatLegendTime(candle.time, resolvedTimeZone)}
        </span>
        {isUsTimeZone && <span className="text-muted-foreground">Giờ New York (ET)</span>}
        {ohlc.map(([name, value]) => (
          <span key={name}>
            {name} {formatOptional(value, formatPrice)}
          </span>
        ))}
      </p>
      {series.map((indicator, index) => (
        <p key={`${index}-${indicator.id}`} className="flex gap-2">
          <span className="font-medium">{indicatorLabel(indicator.params)}</span>
          {outputValuesAt(indicator, candle?.time).map(({ name, value, raw }) => (
            <span key={name} data-output={name} data-value={raw}>{Object.keys(indicator.outputs).length > 1 ? `${name} ${value}` : value}</span>
          ))}
        </p>
      ))}
    </div>
  );
}
