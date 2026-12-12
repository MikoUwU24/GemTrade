import {
  foreignHistoryResponseSchema,
  foreignTopResponseSchema,
  timeSalesResponseSchema,
} from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../api/context";

export const TIME_SALES_POLL_MS = 5000;
const FOREIGN_DAYS = 30;
const TOP_LIMIT = 10;
const TOP_POLL_MS = 15_000;

export function useForeignHistory(symbol: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["foreign", "history", symbol],
    queryFn: async () =>
      foreignHistoryResponseSchema.parse(await api.send("GET", `/market/foreign/${encodeURIComponent(symbol)}?days=${String(FOREIGN_DAYS)}`)),
  });
}

export function useForeignTop() {
  const api = useApi();
  return useQuery({
    queryKey: ["foreign", "top"],
    queryFn: async () => foreignTopResponseSchema.parse(await api.send("GET", `/market/foreign/top?limit=${String(TOP_LIMIT)}`)),
    refetchInterval: TOP_POLL_MS,
  });
}

/** BR-127: today's tape polls every 5 s; the previous session is fixed. Polling pauses while the browser tab is hidden. */
export function useTimeSales(symbol: string, session: "current" | "previous") {
  const api = useApi();
  return useQuery({
    queryKey: ["trades", symbol, session],
    queryFn: async () =>
      timeSalesResponseSchema.parse(await api.send("GET", `/market/trades/${encodeURIComponent(symbol)}?session=${session}`)),
    refetchInterval: session === "current" ? TIME_SALES_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}
