import { quotesResponseSchema, type QuotesResponse } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useApi } from "../api/context";
import { useRealtime } from "../realtime/RealtimeProvider";

/** Loads the current quotes of a few symbols so they show before the first realtime frame. */
export function useSeedQuotes(symbols: string): void {
  const api = useApi();
  const { store } = useRealtime();
  const { data } = useQuery<QuotesResponse, Error>({
    queryKey: ["quotes", "symbols", symbols],
    queryFn: async () =>
      quotesResponseSchema.parse(await api.send("GET", `/quotes?symbols=${encodeURIComponent(symbols)}`)),
    enabled: symbols !== "",
  });
  useEffect(() => {
    if (!data) return;
    store.seedQuotes(data.quotes);
    store.applySession({ phase: data.session });
  }, [data, store]);
}
