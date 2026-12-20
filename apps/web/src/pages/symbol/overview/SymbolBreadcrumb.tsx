import { marketPagePath, type Market } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { displaySymbolRoot, exchangeDisplayName } from "../../../international/exchange-label";

interface SymbolBreadcrumbProperties {
  readonly symbol: string;
  readonly market: Market;
  readonly exchange: string | undefined;
  readonly sector: string | null | undefined;
}

const LINK_CLASS = "hover:text-foreground hover:underline";

/** Thị trường › sàn › ngành › mã; the exchange opens its market page (BR-200). */
export function SymbolBreadcrumb({ symbol, market, exchange, sector }: SymbolBreadcrumbProperties) {
  return (
    <nav aria-label="Vị trí">
      <ol className="flex flex-wrap gap-x-1.5 text-xs text-muted-foreground [&>li+li]:before:mr-1.5 [&>li+li]:before:content-['›']">
        <li><Link to="/market" className={LINK_CLASS}>Thị trường</Link></li>
        {exchange !== undefined && (
          <li><Link to={marketPagePath(market)} className={LINK_CLASS}>{exchangeDisplayName(exchange)}</Link></li>
        )}
        {sector != null && <li>{sector}</li>}
        <li aria-current="page" className="font-semibold text-foreground">{displaySymbolRoot(symbol)}</li>
      </ol>
    </nav>
  );
}
