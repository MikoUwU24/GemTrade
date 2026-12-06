import { Link } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { DepthLadder } from "../../market/DepthLadder";
import { quoteTexts } from "../../market/format-quote";
import { LimitScale } from "../../market/LimitScale";
import { Sparkline } from "../../market/Sparkline";
import { useIntradayCloses } from "../../market/use-intraday";
import { useQuote } from "../../realtime/use-quote";
import { priceColor, priceColorClass, priceColorVariable } from "./price-color";

const SPARK_WIDTH = 280;
const SPARK_HEIGHT = 90;

interface BoardPeekProperties {
  readonly symbol: string;
  readonly priceScale: number;
  readonly onClose: () => void;
}

/** Side panel of the selected row: enough to decide whether to open the chart or the ticket. */
export function BoardPeek({ symbol, priceScale, onClose }: BoardPeekProperties) {
  const quote = useQuote(symbol);
  const closes = useIntradayCloses(symbol, true);
  const routeParameters = useMemo(() => ({ symbol }), [symbol]);
  if (!quote) return null;
  const texts = quoteTexts(quote, priceScale);
  const color = priceColor(quote.px, quote);
  return (
    <aside aria-label={`Xem nhanh ${symbol}`} className="panel flex flex-col self-start lg:w-80 lg:shrink-0">
      <div className="flex items-center justify-between border-b px-3 py-1.5">
        <h2 className="ticker text-lg">{symbol}</h2>
        <Button variant="ghost" size="icon-xs" aria-label="Đóng xem nhanh" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="flex flex-col gap-3 p-3">
        <p className={`flex items-baseline gap-2 ${priceColorClass(color)}`}>
          <span className="text-3xl font-semibold">{texts.price}</span>
          <span className="text-sm">
            {texts.change} ({texts.changePercent})
          </span>
        </p>
        <LimitScale quote={quote} priceScale={priceScale} />
        <div className="h-24">
          <Sparkline values={closes} baseline={quote.ref} color={priceColorVariable(color)} width={SPARK_WIDTH} height={SPARK_HEIGHT} />
        </div>
      </div>
      <div className="border-t">
        <DepthLadder quote={quote} priceScale={priceScale} />
      </div>
      <div className="grid grid-cols-2 gap-2 border-t p-3">
        <Button asChild variant="outline">
          <Link to="/symbol/$symbol" params={routeParameters}>
            Mở biểu đồ
          </Link>
        </Button>
        <Button asChild>
          <Link to="/trade" search={routeParameters}>
            Đặt lệnh
          </Link>
        </Button>
      </div>
    </aside>
  );
}
