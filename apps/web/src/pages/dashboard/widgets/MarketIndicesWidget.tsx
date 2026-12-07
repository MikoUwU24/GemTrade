import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { formatCompact, quoteTexts } from "../../../market/format-quote";
import { useSeedQuotes } from "../../../market/use-seed-quotes";
import { useQuote } from "../../../realtime/use-quote";
import { priceColor, priceColorClass } from "../../board/price-color";

const DASHBOARD_INDICES = [
  { symbol: "VNINDEX", label: "VN-Index" },
  { symbol: "VN30", label: "VN30" },
  { symbol: "HNXINDEX", label: "HNX-Index" },
] as const;

const INDEX_SYMBOLS_CSV = DASHBOARD_INDICES.map((item) => item.symbol).join(",");
const INDEX_PRICE_SCALE = 2;

function IndexRow({ symbol, label }: { readonly symbol: string; readonly label: string }) {
  const quote = useQuote(symbol);
  const linkParams = useMemo(() => ({ symbol }), [symbol]);
  const texts = quote ? quoteTexts(quote, INDEX_PRICE_SCALE) : null;
  const colorClass = quote ? priceColorClass(priceColor(quote.px, quote)) : "text-muted-foreground";

  return (
    <li className="border-b py-2 first:pt-0 last:border-b-0 last:pb-0">
      <Link to="/symbol/$symbol" params={linkParams} className="flex items-center justify-between gap-2 hover:text-primary">
        <div>
          <p className="font-semibold">{label}</p>
          <p className="text-[11px] text-muted-foreground">
            KL: {quote ? formatCompact(quote.vol) : "—"}
          </p>
        </div>
        <div className={`figures text-right ${colorClass}`}>
          <p className="text-sm font-semibold">{texts ? texts.price : "—"}</p>
          <p className="text-[11px]">
            {texts ? `${texts.change} (${texts.changePercent})` : "—"}
          </p>
        </div>
      </Link>
    </li>
  );
}

export function MarketIndicesWidget() {
  useSeedQuotes(INDEX_SYMBOLS_CSV);

  return (
    <ul className="flex flex-col text-xs">
      {DASHBOARD_INDICES.map((item) => (
        <IndexRow key={item.symbol} symbol={item.symbol} label={item.label} />
      ))}
    </ul>
  );
}
