import type { Quote } from "@gemtrade/contracts";
import { useMemo } from "react";
import { createScaledPriceFormatter, formatNumber } from "../lib/format-number";
import { priceColor, priceColorClass } from "../pages/board/price-color";

type Level = readonly [number, number];

const FULL_PERCENT = 100;

interface DepthRowProperties {
  readonly level: Level;
  readonly side: "bid" | "ask";
  readonly largest: number;
  readonly quote: Quote;
  readonly formatPrice: (scaledPrice: number) => string;
}

function DepthRow({ level, side, largest, quote, formatPrice }: DepthRowProperties) {
  const [price, quantity] = level;
  const barStyle = useMemo(() => ({ width: `${(quantity / largest) * FULL_PERCENT}%` }), [quantity, largest]);
  return (
    <li className="relative flex justify-between px-3 py-1 text-sm">
      <span
        aria-hidden
        className={`absolute inset-y-0 right-0 transition-[width] duration-200 ${side === "bid" ? "bg-up/15" : "bg-down/15"}`}
        style={barStyle}
      />
      <span className={`relative ${priceColorClass(priceColor(price, quote))}`}>{formatPrice(price)}</span>
      <span className="relative">{formatNumber(quantity)}</span>
    </li>
  );
}

const EMPTY_MESSAGE = "Chưa có dư mua, dư bán.";

/** Three best levels each side, sells on top so the spread sits in the middle. */
export function DepthLadder({ quote, priceScale }: { readonly quote: Quote | undefined; readonly priceScale: number }) {
  const formatPrice = useMemo(() => createScaledPriceFormatter(priceScale), [priceScale]);
  const bids = quote?.bid.filter((level) => level[0] > 0) ?? [];
  const asks = quote?.ask.filter((level) => level[0] > 0) ?? [];
  const largest = Math.max(1, ...bids.map((level) => level[1]), ...asks.map((level) => level[1]));
  if (!quote || bids.length + asks.length === 0) return <p className="px-3 py-3 text-sm text-muted-foreground">{EMPTY_MESSAGE}</p>;
  return (
    <div>
      <ul aria-label="Dư bán">
        {asks.toReversed().map((level) => (
          <DepthRow key={level[0]} level={level} side="ask" largest={largest} quote={quote} formatPrice={formatPrice} />
        ))}
      </ul>
      <ul aria-label="Dư mua" className="border-t border-dashed">
        {bids.map((level) => (
          <DepthRow key={level[0]} level={level} side="bid" largest={largest} quote={quote} formatPrice={formatPrice} />
        ))}
      </ul>
    </div>
  );
}
