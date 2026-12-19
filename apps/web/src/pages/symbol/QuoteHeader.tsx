import { type InternationalMarket, isInternationalMarket, type Market, type QuoteWithFreshness } from "@gemtrade/contracts";
import { useMemo } from "react";
import { canRenderFreshPrice, FreshnessBadge, FreshPrice } from "../../international/FreshnessBadge";
import { createInternationalPriceFormatter } from "../../international/market-display";
import { createScaledPriceFormatter, formatNumber } from "../../lib/format-number";
import { quoteTexts } from "../../market/format-quote";
import { LimitScale } from "../../market/LimitScale";
import { priceColor, priceColorClass } from "../board/price-color";

interface QuoteHeaderProperties {
  readonly quote: QuoteWithFreshness;
  readonly priceScale: number;
  readonly market?: Market | undefined;
}

function statRows(
  quote: QuoteWithFreshness,
  priceScale: number,
  showPrices: boolean,
): readonly (readonly [string, string])[] {
  const formatPrice = createScaledPriceFormatter(priceScale);
  const priceOrDash = (value: number) => (showPrices && value > 0 ? formatPrice(value) : "—");
  return [
    ["Mở cửa", priceOrDash(quote.open)],
    ["Cao", priceOrDash(quote.high)],
    ["Thấp", priceOrDash(quote.low)],
    ["Khối lượng", showPrices ? formatNumber(quote.vol) : "—"],
  ];
}

function StatList({ rows }: { readonly rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function InternationalQuoteHeader({
  quote,
  priceScale,
  market,
}: {
  readonly quote: QuoteWithFreshness;
  readonly priceScale: number;
  readonly market: InternationalMarket;
}) {
  const fresh = canRenderFreshPrice(quote.freshness);
  const formatPrice = useMemo(() => createInternationalPriceFormatter(market), [market]);
  const texts = quoteTexts(quote, priceScale);
  const colorClass = fresh && quote.px > 0 ? priceColorClass(priceColor(quote.px, quote)) : "";
  const price = quote.px > 0 ? quote.px : null;

  return (
    <>
      <div className="flex flex-col gap-1">
        <p className={`flex items-baseline gap-3 ${colorClass}`}>
          <FreshPrice
            price={price}
            freshness={quote.freshness}
            formatPrice={formatPrice}
            className="text-4xl font-semibold tracking-tight"
          />
          {fresh && quote.px > 0 && (
            <span className="text-sm font-semibold whitespace-nowrap">
              {texts.change} ({texts.changePercent})
            </span>
          )}
        </p>
        <FreshnessBadge freshness={quote.freshness} market={market} />
      </div>
      <StatList rows={statRows(quote, priceScale, fresh)} />
    </>
  );
}

export function QuoteHeader({ quote, priceScale, market = "vn" }: QuoteHeaderProperties) {
  if (isInternationalMarket(market)) {
    return <InternationalQuoteHeader quote={quote} priceScale={priceScale} market={market} />;
  }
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
      <StatList rows={statRows(quote, priceScale, true)} />
    </>
  );
}
