import { useCallback, useState } from "react";

import { useForeignLatest } from "../../foreign/use-foreign-latest";

import { useMe } from "../../auth/use-me";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { BreadthBar } from "../../market/BreadthBar";
import { useWatchlists } from "../../watchlist/use-watchlists";
import { boardFilterOptions } from "./board-filters";
import { BoardPeek } from "./BoardPeek";
import { BoardTable } from "./BoardTable";
import { useBoardRows } from "./use-board-rows";
import { useBoardView } from "./use-board-view";

export interface BoardPageProperties {
  readonly group: string;
  readonly onGroupChange: (group: string) => void;
}

export function BoardPage({ group, onGroupChange }: BoardPageProperties) {
  const { me } = useMe();
  const isVerified = Boolean(me?.emailVerified);
  const watchlistsQuery = useWatchlists({
    userId: isVerified ? me?.id : undefined,
    enabled: isVerified,
  });
  const watchlists = isVerified ? (watchlistsQuery.data ?? []) : [];
  const options = boardFilterOptions(watchlists);
  const { symbols, priceScaleOf, isLoading, error } = useBoardRows(group);
  const { arranged, breadth, sort, state, setState, toggleSort } = useBoardView(symbols);
  const [peeked, setPeeked] = useState<string | null>(null);
  const togglePeek = useCallback((symbol: string) => setPeeked((current) => (current === symbol ? null : symbol)), []);
  const closePeek = useCallback(() => setPeeked(null), []);
  const [windowSymbols, setWindowSymbols] = useState<readonly string[]>([]);
  const foreign = useForeignLatest(windowSymbols);
  const foreignNetOf = useCallback((symbol: string) => foreign.get(symbol)?.netValue, [foreign]);

  return (
    <main className="flex flex-col gap-3 p-3">
      <h1 className="sr-only">Bảng giá</h1>
      <div className="panel flex flex-wrap items-center gap-x-6 gap-y-2 pr-3">
        <SegmentedTabs label="Bộ lọc bảng giá" options={options} value={group} onChange={onGroupChange} />
        <BreadthBar breadth={breadth} selected={state} onSelect={setState} />
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          Không tải được bảng giá, vui lòng thử lại sau.
        </p>
      )}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Đang tải bảng giá…</p>
      ) : (
        <div className="flex flex-col gap-3 lg:flex-row">
          <BoardTable
            symbols={arranged}
            priceScaleOf={priceScaleOf}
            sort={sort}
            onSort={toggleSort}
            selectedSymbol={peeked}
            onSelect={togglePeek}
            foreignNetOf={foreignNetOf}
            onWindowChange={setWindowSymbols}
          />
          {peeked !== null && <BoardPeek symbol={peeked} priceScale={priceScaleOf(peeked)} onClose={closePeek} />}
        </div>
      )}
    </main>
  );
}
