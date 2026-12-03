import type { Quote } from "@gemtrade/contracts";
import { createScaledPriceFormatter } from "../lib/format-number";
import { LimitRail } from "./LimitRail";

/** The limit rail with its floor, reference and ceiling prices written out. */
export function LimitScale({ quote, priceScale }: { readonly quote: Quote; readonly priceScale: number }) {
  if (quote.ceil <= 0 || quote.floor <= 0) return null;
  const formatPrice = createScaledPriceFormatter(priceScale);
  return (
    <div className="w-full">
      <LimitRail px={quote.px} limits={quote} size="lg" />
      <dl className="figures mt-1 flex justify-between text-xs">
        <div className="flex gap-1 text-floor">
          <dt>Sàn</dt>
          <dd>{formatPrice(quote.floor)}</dd>
        </div>
        <div className="flex gap-1 text-ref">
          <dt>TC</dt>
          <dd>{formatPrice(quote.ref)}</dd>
        </div>
        <div className="flex gap-1 text-ceil">
          <dt>Trần</dt>
          <dd>{formatPrice(quote.ceil)}</dd>
        </div>
      </dl>
    </div>
  );
}
