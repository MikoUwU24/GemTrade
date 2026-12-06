import { quotesResponseSchema, sessionResponseSchema, type QuotesResponse, type SessionResponse } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";

import { useApi } from "../../api/context";
import { useRealtime } from "../../realtime/RealtimeProvider";

const SYMBOL_SEPARATOR = ",";
// Rows scrolled out of view have no realtime channel, so breadth and sorting rely on this refresh.
const SNAPSHOT_REFRESH_MS = 15_000;

export interface BoardRowsState {
  readonly symbols: readonly string[];
  readonly priceScaleOf: (symbol: string) => number;
  readonly isLoading: boolean;
  readonly error: Error | null;
}

export function useBoardRows(group: string): BoardRowsState {
  const api = useApi();
  const { store } = useRealtime();

  const quotesQuery = useQuery<QuotesResponse, Error>({
    queryKey: ["quotes", group],
    queryFn: async () =>
      quotesResponseSchema.parse(await api.send("GET", `/quotes?group=${encodeURIComponent(group)}`)),
    refetchInterval: SNAPSHOT_REFRESH_MS,
  });

  const sessionQuery = useQuery<SessionResponse, Error>({
    queryKey: ["session"],
    queryFn: async () => sessionResponseSchema.parse(await api.send("GET", "/session")),
  });

  useEffect(() => {
    if (!quotesQuery.data) return;
    store.seedQuotes(quotesQuery.data.quotes);
    store.applySession({ phase: quotesQuery.data.session });
  }, [quotesQuery.data, store]);

  useEffect(() => {
    if (!sessionQuery.data) return;
    store.applySession(sessionQuery.data);
  }, [sessionQuery.data, store]);

  const scales = quotesQuery.data?.priceScales;
  const priceScaleOf = useCallback((symbol: string) => scales?.[symbol] ?? 0, [scales]);
  // Stable identity: BoardTable re-subscribes and rebuilds rows whenever this array changes.
  const symbolList = quotesQuery.data?.quotes.map((item) => item.sym).join(SYMBOL_SEPARATOR) ?? "";
  const symbols = useMemo(() => (symbolList === "" ? [] : symbolList.split(SYMBOL_SEPARATOR)), [symbolList]);

  return {
    symbols,
    priceScaleOf,
    isLoading: quotesQuery.isLoading,
    error: quotesQuery.error ?? null,
  };
}
