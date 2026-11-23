import type { Bar } from "@gemtrade/contracts";

export interface Candle {
  readonly time: string;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

const DECIMAL_BASE = 10;

export function toCandles(bars: readonly Bar[], priceScale: number): Candle[] {
  const divisor = DECIMAL_BASE ** priceScale;
  return bars.map((bar) => ({
    time: bar.time,
    open: bar.open / divisor,
    high: bar.high / divisor,
    low: bar.low / divisor,
    close: bar.close / divisor,
    volume: bar.volume,
  }));
}
