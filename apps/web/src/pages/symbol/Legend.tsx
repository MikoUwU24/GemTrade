import type { Candle, IndicatorSeries } from "../../chart-data";
import { indicatorLabel } from "./indicator-label";
import { candleAt, formatOptional, MISSING_VALUE, outputValuesAt } from "./legend-values";

interface LegendProperties {
  readonly candles: readonly Candle[];
  readonly series: readonly IndicatorSeries[];
  readonly time: string | null;
}

export function Legend({ candles, series, time }: LegendProperties) {
  const candle = candleAt(candles, time);
  const ohlc = [
    ["O", candle?.open],
    ["H", candle?.high],
    ["L", candle?.low],
    ["C", candle?.close],
  ] as const;

  return (
    <div aria-label="Chú giải" className="flex flex-col gap-0.5 text-xs tabular-nums">
      <p className="flex gap-3">
        <span className="text-muted-foreground">{candle?.time ?? MISSING_VALUE}</span>
        {ohlc.map(([name, value]) => (
          <span key={name}>
            {name} {formatOptional(value)}
          </span>
        ))}
      </p>
      {series.map((indicator, index) => (
        <p key={`${index}-${indicator.id}`} className="flex gap-2">
          <span className="font-medium">{indicatorLabel(indicator.params)}</span>
          {outputValuesAt(indicator, candle?.time).map(({ name, value }) => (
            <span key={name}>{Object.keys(indicator.outputs).length > 1 ? `${name} ${value}` : value}</span>
          ))}
        </p>
      ))}
    </div>
  );
}
