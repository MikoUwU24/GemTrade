import { splitMarketSymbol } from "@gemtrade/contracts";
import { formatMoney } from "../format/money";
import { displaySymbolRoot } from "../international/exchange-label";
import { FreshnessBadge, FreshPrice } from "../international/FreshnessBadge";
import { quoteTexts } from "../market/format-quote";
import { DepthLadder } from "../market/DepthLadder";
import { LimitScale } from "../market/LimitScale";
import { useSeedQuotes } from "../market/use-seed-quotes";
import { priceColor, priceColorClass } from "../pages/board/price-color";
import { useQuote } from "../realtime/use-quote";

const formatUsd = (price: number): string => formatMoney(price, "USD");

/** Live price, daily band and depth of the symbol on the ticket. */
export function TicketQuote({ symbol, priceScale }: { readonly symbol: string; readonly priceScale: number }) {
  useSeedQuotes(symbol);
  const quote = useQuote(symbol);
  if (!quote) return null;

  if (splitMarketSymbol(symbol).market === "us") {
    const price = quote.px > 0 ? quote.px : null;
    return (
      <section aria-label={`Diễn biến ${symbol}`} className="panel">
        <div className="flex flex-col gap-1.5 p-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="ticker text-lg">{displaySymbolRoot(symbol)}</span>
            <FreshPrice
              price={price}
              freshness={quote.freshness}
              formatPrice={formatUsd}
              className="text-2xl font-semibold"
            />
          </div>
          <FreshnessBadge freshness={quote.freshness} market="us" />
        </div>
      </section>
    );
  }

  if (quote.px <= 0) return null;
  const texts = quoteTexts(quote, priceScale);
  return (
    <section aria-label={`Diễn biến ${symbol}`} className="panel">
      <div className="flex flex-col gap-2 border-b p-3">
        <p className="flex items-baseline justify-between">
          <span className="ticker text-lg">{symbol}</span>
          <span className={`flex items-baseline gap-2 ${priceColorClass(priceColor(quote.px, quote))}`}>
            <span className="text-2xl font-semibold">{texts.price}</span>
            <span className="text-xs">{texts.changePercent}</span>
          </span>
        </p>
        <LimitScale quote={quote} priceScale={priceScale} />
      </div>
      <DepthLadder quote={quote} priceScale={priceScale} />
    </section>
  );
}
