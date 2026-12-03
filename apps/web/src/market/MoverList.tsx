import type { Quote } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { priceColor, priceColorClass } from "../pages/board/price-color";
import { formatCompact, quoteTexts, tradedValue } from "./format-quote";
import { LimitRail } from "./LimitRail";

interface MoverListProperties {
  readonly quotes: readonly Quote[];
  readonly priceScaleOf: (symbol: string) => number;
}

function MoverRow({ quote, priceScale }: { readonly quote: Quote; readonly priceScale: number }) {
  const texts = quoteTexts(quote, priceScale);
  const colorClass = priceColorClass(priceColor(quote.px, quote));
  const linkParameters = useMemo(() => ({ symbol: quote.sym }), [quote.sym]);
  return (
    <li>
      <Link
        to="/symbol/$symbol"
        params={linkParameters}
        className="grid grid-cols-[4.5rem_1fr_4.5rem_4.5rem] items-center gap-3 px-3 py-2 text-sm hover:bg-accent"
      >
        <span className="flex flex-col">
          <span className="ticker">{quote.sym}</span>
          <span className="figures text-xs text-muted-foreground">{formatCompact(tradedValue(quote))}</span>
        </span>
        <LimitRail px={quote.px} limits={quote} />
        <span className={`text-right ${colorClass}`}>{texts.price}</span>
        <span className={`text-right font-semibold ${colorClass}`}>{texts.changePercent}</span>
      </Link>
    </li>
  );
}

export function MoverList({ quotes, priceScaleOf }: MoverListProperties) {
  return (
    <ol className="divide-y">
      {quotes.map((quote) => (
        <MoverRow key={quote.sym} quote={quote} priceScale={priceScaleOf(quote.sym)} />
      ))}
    </ol>
  );
}
