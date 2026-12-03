import { useCallback, useMemo, useState } from "react";
import { countBreadth } from "../../market/breadth";
import { useQuotesSnapshot } from "../../market/use-quotes-snapshot";
import { arrangeSymbols, nextSort, type BoardSort, type SortKey } from "./board-sort";
import type { PriceColor } from "./price-color";

const SEPARATOR = ",";

/** Sort order, state filter and breadth of the board; the array identity changes only with its content. */
export function useBoardView(symbols: readonly string[]) {
  const quotes = useQuotesSnapshot(symbols);
  const [sort, setSort] = useState<BoardSort | null>(null);
  const [state, setState] = useState<PriceColor | null>(null);
  const breadth = useMemo(() => countBreadth(quotes), [quotes]);
  const arrangedList = useMemo(() => arrangeSymbols(quotes, sort, state).join(SEPARATOR), [quotes, sort, state]);
  const arranged = useMemo(() => (arrangedList === "" ? [] : arrangedList.split(SEPARATOR)), [arrangedList]);
  const toggleSort = useCallback((key: SortKey) => setSort((current) => nextSort(current, key)), []);
  return { arranged, breadth, sort, state, setState, toggleSort };
}
