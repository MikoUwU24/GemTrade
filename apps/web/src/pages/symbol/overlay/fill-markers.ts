import type { ChartOverlay } from "@gemtrade/contracts";

import type { OverlayMarker } from "../../../chart/surface";
import type { Candle } from "../../../chart-data";
import { candleTimeMillis } from "../../../chart/chart-time";
import { createPriceFormatter, formatNumber } from "../../../lib/format-number";

const DECIMAL_BASE = 10;

interface FillBucket {
  readonly time: string;
  buyQuantity: number;
  sellQuantity: number;
  totalValue: number;
  totalQuantity: number;
}

export function candleForFill(candles: readonly Candle[], barTs: string): Candle | undefined {
  const fillMillis = Date.parse(barTs);
  for (let index = candles.length - 1; index >= 0; index -= 1) {
    const candle = candles[index]!;
    if (fillMillis >= candleTimeMillis(candle.time)) return candle;
  }
  return undefined;
}

export function bucketFills(
  fills: ChartOverlay["fills"], candles: readonly Candle[], priceScale: number,
): OverlayMarker[] {
  const buckets = new Map<string, FillBucket>();
  for (const fill of fills) {
    const candle = candleForFill(candles, fill.barTs);
    if (candle === undefined) continue;
    const bucket = buckets.get(candle.time) ?? { time: candle.time, buyQuantity: 0, sellQuantity: 0, totalValue: 0, totalQuantity: 0 };
    if (fill.side === "buy") bucket.buyQuantity += fill.quantity;
    else bucket.sellQuantity += fill.quantity;
    bucket.totalValue += fill.quantity * fill.avgPrice;
    bucket.totalQuantity += fill.quantity;
    buckets.set(candle.time, bucket);
  }
  const priceFormat = createPriceFormatter(priceScale);
  const divisor = DECIMAL_BASE ** priceScale;
  return [...buckets.values()].map((bucket) => {
    const price = priceFormat(bucket.totalValue / bucket.totalQuantity / divisor);
    if (bucket.buyQuantity > 0 && bucket.sellQuantity > 0) {
      return { time: bucket.time, shape: "circle", position: "axis", text: `Mua ${formatNumber(bucket.buyQuantity)} · Bán ${formatNumber(bucket.sellQuantity)} @ ${price}` };
    }
    const buy = bucket.buyQuantity > 0;
    return {
      time: bucket.time, shape: buy ? "arrowUp" : "arrowDown", position: buy ? "below" : "above",
      text: `${buy ? "Mua" : "Bán"} ${formatNumber(bucket.totalQuantity)} @ ${price}`,
    };
  });
}
