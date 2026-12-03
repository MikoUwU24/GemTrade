import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { priceColor, priceColorClass, priceColorVariable } from "../pages/board/price-color";
import { SessionBadge } from "../pages/board/SessionBadge";
import { useQuote } from "../realtime/use-quote";
import { useSession } from "../realtime/use-session";
import { formatCompact, quoteTexts } from "./format-quote";
import { Sparkline } from "./Sparkline";
import { useIntradayCloses } from "./use-intraday";
import { useSeedQuotes } from "./use-seed-quotes";

const INDEXES = [
  { symbol: "VNINDEX", label: "VN-Index" },
  { symbol: "VN30", label: "VN30" },
  { symbol: "HNXINDEX", label: "HNX-Index" },
  { symbol: "UPCOMINDEX", label: "UPCoM" },
] as const;
const INDEX_PRICE_SCALE = 2;
const SPARK_WIDTH = 72;
const SPARK_HEIGHT = 26;
const INDEX_LIST = INDEXES.map((item) => item.symbol).join(",");

function IndexItem({ symbol, label }: { readonly symbol: string; readonly label: string }) {
  const quote = useQuote(symbol);
  const closes = useIntradayCloses(symbol, quote !== undefined);
  const linkParameters = useMemo(() => ({ symbol }), [symbol]);
  if (!quote) return null;
  const texts = quoteTexts(quote, INDEX_PRICE_SCALE);
  const color = priceColor(quote.px, quote);
  return (
    <Link
      to="/symbol/$symbol"
      params={linkParameters}
      className="flex shrink-0 items-center gap-3 border-r px-4 py-1.5 hover:bg-accent"
    >
      <span className="flex flex-col">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className={`text-sm font-semibold ${priceColorClass(color)}`}>{texts.price}</span>
      </span>
      <span className="block h-[26px] w-[72px]">
        <Sparkline values={closes} baseline={quote.ref} color={priceColorVariable(color)} width={SPARK_WIDTH} height={SPARK_HEIGHT} />
      </span>
      <span className="figures flex flex-col text-right text-xs">
        <span className={priceColorClass(color)}>
          {texts.change} ({texts.changePercent})
        </span>
        <span className="text-muted-foreground">KL {formatCompact(quote.vol)}</span>
      </span>
    </Link>
  );
}

export function IndexStrip() {
  useSeedQuotes(INDEX_LIST);
  const session = useSession();
  return (
    <div aria-label="Chỉ số thị trường" role="region" className="flex items-stretch overflow-x-auto border-b bg-panel [scrollbar-width:none]">
      {INDEXES.map((item) => (
        <IndexItem key={item.symbol} symbol={item.symbol} label={item.label} />
      ))}
      <span className="ml-auto flex shrink-0 items-center px-4">
        <SessionBadge phase={session.phase} delayMs={session.delayMs} />
      </span>
    </div>
  );
}
