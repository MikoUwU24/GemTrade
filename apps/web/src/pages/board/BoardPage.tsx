import { useCallback, useMemo, useState } from "react";

import { useForeignLatest } from "../../foreign/use-foreign-latest";

import { useMe } from "../../auth/use-me";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { MarketSelector } from "../../market/MarketSelector";
import { BreadthBar } from "../../market/BreadthBar";
import { useWatchlists } from "../../watchlist/use-watchlists";
import { useDebounced } from "../../search/useDebounced";
import { visibleColumns } from "./board-columns";
import { boardFilterOptions } from "./board-filters";
import { BoardColumnsPanel } from "./columns/BoardColumnsPanel";
import { useBoardColumns } from "./columns/use-board-columns";
import { BoardPeek } from "./BoardPeek";
import { BoardTable } from "./BoardTable";
import { useBoardRows } from "./use-board-rows";
import { useBoardView } from "./use-board-view";

export interface BoardPageProperties {
  readonly group: string;
  readonly onGroupChange: (group: string) => void;
}

function useFilterOptions() {
  const { me } = useMe();
  const isVerified = Boolean(me?.emailVerified);
  const watchlistsQuery = useWatchlists({
    userId: isVerified ? me?.id : undefined,
    enabled: isVerified,
  });
  return boardFilterOptions(isVerified ? (watchlistsQuery.data ?? []) : []);
}

const WINDOW_SETTLE_MS = 300;
const NO_SYMBOLS: readonly string[] = [];

/**
 * F-23 foreign net for the rendered rows only, polled while the board is open. The window settles
 * for 300 ms first, so scrolling does not fire one request per row; nothing is fetched while the column is hidden.
 */
function useWindowForeignNet(isShown: boolean) {
  const [windowSymbols, setWindowSymbols] = useState<readonly string[]>([]);
  const settled = useDebounced(windowSymbols, WINDOW_SETTLE_MS);
  const foreign = useForeignLatest(isShown ? settled : NO_SYMBOLS);
  const foreignNetOf = useCallback((symbol: string) => foreign.get(symbol)?.netValue, [foreign]);
  return { foreignNetOf, setWindowSymbols };
}

export function BoardPage({ group, onGroupChange }: BoardPageProperties) {
  const options = useFilterOptions();
  const { symbols, priceScaleOf, isLoading, error } = useBoardRows(group);
  const { arranged, breadth, sort, state, setState, toggleSort } = useBoardView(symbols);
  const [peeked, setPeeked] = useState<string | null>(null);
  const togglePeek = useCallback((symbol: string) => setPeeked((current) => (current === symbol ? null : symbol)), []);
  const closePeek = useCallback(() => setPeeked(null), []);
  const boardColumns = useBoardColumns();
  const shownColumns = useMemo(() => visibleColumns(boardColumns.columns), [boardColumns.columns]);
  const { foreignNetOf, setWindowSymbols } = useWindowForeignNet(shownColumns.includes("foreignNet"));

  return (
    <main className="flex flex-col gap-3 p-3">
      <h1 className="sr-only">Bảng giá</h1>
      <MarketSelector current="vn" target="board" />
      <div className="panel flex flex-wrap items-center gap-x-6 gap-y-2 pr-3">
        <SegmentedTabs label="Bộ lọc bảng giá" options={options} value={group} onChange={onGroupChange} />
        <BreadthBar breadth={breadth} selected={state} onSelect={setState} />
        <div className="ml-auto">
          <BoardColumnsPanel columns={boardColumns.columns} dispatch={boardColumns.dispatch} />
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          Không tải được bảng giá, vui lòng thử lại sau.
        </p>
      )}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Đang tải bảng giá…</p>
      ) : (
        <div data-tour="board" className="flex flex-col gap-3 lg:flex-row">
          <BoardTable
            symbols={arranged}
            priceScaleOf={priceScaleOf}
            sort={sort}
            onSort={toggleSort}
            selectedSymbol={peeked}
            onSelect={togglePeek}
            columns={shownColumns}
            foreignNetOf={foreignNetOf}
            onWindowChange={setWindowSymbols}
          />
          {peeked !== null && <BoardPeek symbol={peeked} priceScale={priceScaleOf(peeked)} onClose={closePeek} />}
        </div>
      )}
    </main>
  );
}
