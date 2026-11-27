import { quotesResponseSchema, sessionResponseSchema, type QuotesResponse, type SessionResponse } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";

import { useApi } from "../../api/context";
import { useRealtime } from "../../realtime/RealtimeProvider";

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
  const symbols = quotesQuery.data?.quotes.map((item) => item.sym) ?? [];
  return {
    symbols,
    priceScaleOf,
    isLoading: quotesQuery.isLoading,
    error: quotesQuery.error ?? null,
  };
}
