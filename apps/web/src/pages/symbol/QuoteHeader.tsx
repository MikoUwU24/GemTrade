import type { Quote } from "@gemtrade/contracts";
import { createScaledPriceFormatter, formatNumber } from "../../lib/format-number";
import { quoteTexts } from "../../market/format-quote";
import { LimitScale } from "../../market/LimitScale";
import { priceColor, priceColorClass } from "../board/price-color";

interface QuoteHeaderProperties {
  readonly quote: Quote;
  readonly priceScale: number;
}

function statRows(quote: Quote, priceScale: number): readonly (readonly [string, string])[] {
  const formatPrice = createScaledPriceFormatter(priceScale);
  const priceOrDash = (value: number) => (value > 0 ? formatPrice(value) : "—");
  return [
    ["Mở cửa", priceOrDash(quote.open)],
    ["Cao", priceOrDash(quote.high)],
    ["Thấp", priceOrDash(quote.low)],
    ["Khối lượng", formatNumber(quote.vol)],
  ];
}

export function QuoteHeader({ quote, priceScale }: QuoteHeaderProperties) {
  const texts = quoteTexts(quote, priceScale);
  const colorClass = priceColorClass(priceColor(quote.px, quote));
  return (
    <>
      <p className={`flex items-baseline gap-3 ${colorClass}`}>
        <span className="text-4xl font-semibold tracking-tight">{texts.price}</span>
        <span className="text-sm font-semibold whitespace-nowrap">
          {texts.change} ({texts.changePercent})
        </span>
      </p>
      <div className="w-full sm:w-72">
        <LimitScale quote={quote} priceScale={priceScale} />
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-1">
        {statRows(quote, priceScale).map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-sm">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
