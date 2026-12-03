import type { Quote } from "@gemtrade/contracts";
import { useBoardRows, type BoardRowsState } from "../pages/board/use-board-rows";
import { useQuotesSnapshot } from "./use-quotes-snapshot";

export interface GroupQuotes extends BoardRowsState {
  readonly quotes: readonly Quote[];
}

export function useGroupQuotes(group: string): GroupQuotes {
  const rows = useBoardRows(group);
  const quotes = useQuotesSnapshot(rows.symbols);
  return { ...rows, quotes };
}
