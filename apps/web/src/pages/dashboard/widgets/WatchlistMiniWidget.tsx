import type { Watchlist } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useMemo, useState, type ChangeEvent } from "react";
import { quoteTexts } from "../../../market/format-quote";
import { useGroupQuotes } from "../../../market/use-group-quotes";
import { useQuote } from "../../../realtime/use-quote";
import { useWatchlists } from "../../../watchlist/use-watchlists";
import { priceColor, priceColorClass } from "../../board/price-color";

const MAX_SHOWN_SYMBOLS = 12;

function WatchlistSymbolRow({ symbol, priceScale }: { readonly symbol: string; readonly priceScale: number }) {
  const quote = useQuote(symbol);
  const linkParams = useMemo(() => ({ symbol }), [symbol]);
  const texts = quote ? quoteTexts(quote, priceScale) : null;
  const colorClass = quote ? priceColorClass(priceColor(quote.px, quote)) : "text-muted-foreground";

  return (
    <li className="flex items-center justify-between gap-2 border-b py-1.5 last:border-b-0">
      <Link to="/symbol/$symbol" params={linkParams} className="ticker text-xs hover:text-primary hover:underline">
        {symbol}
      </Link>
      <div className={`figures flex items-center gap-2 text-xs ${colorClass}`}>
        <span className="font-medium">{texts ? texts.price : "—"}</span>
        <span className="w-14 text-right">{texts ? texts.changePercent : "—"}</span>
      </div>
    </li>
  );
}

function WatchlistSymbolList({ watchlist }: { readonly watchlist: Watchlist }) {
  const { priceScaleOf } = useGroupQuotes(`watchlist:${watchlist.id}`);
  const shownSymbols = useMemo(
    () => watchlist.items.slice(0, MAX_SHOWN_SYMBOLS).map((item) => item.symbol),
    [watchlist.items],
  );

  if (shownSymbols.length === 0) {
    return <p className="text-muted-foreground">Danh sách &quot;{watchlist.name}&quot; chưa có mã nào.</p>;
  }
  return (
    <ul>
      {shownSymbols.map((symbol) => (
        <WatchlistSymbolRow key={symbol} symbol={symbol} priceScale={priceScaleOf(symbol)} />
      ))}
    </ul>
  );
}

export function WatchlistMiniWidget() {
  const watchlistsQuery = useWatchlists();
  const [selectedId, setSelectedId] = useState<string>("");
  const watchlists = useMemo(() => watchlistsQuery.data ?? [], [watchlistsQuery.data]);
  const active = useMemo(
    () => watchlists.find((list) => list.id === selectedId) ?? watchlists[0],
    [watchlists, selectedId],
  );

  const handleSelectChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => setSelectedId(event.target.value),
    [],
  );

  if (watchlistsQuery.isLoading) return <p className="text-xs text-muted-foreground">Đang tải danh sách theo dõi…</p>;
  if (watchlistsQuery.isError) return <p role="alert" className="text-xs text-destructive">Không tải được danh sách theo dõi.</p>;
  if (!active) return <p className="text-xs text-muted-foreground">Chưa có danh sách theo dõi.</p>;

  return (
    <div className="flex flex-col gap-2 text-xs">
      {watchlists.length > 1 && (
        <select aria-label="Chọn danh sách theo dõi" value={active.id} onChange={handleSelectChange} className="rounded border bg-panel px-2 py-1 text-xs">
          {watchlists.map((list) => (
            <option key={list.id} value={list.id}>{list.name}</option>
          ))}
        </select>
      )}
      <WatchlistSymbolList watchlist={active} />
    </div>
  );
}
