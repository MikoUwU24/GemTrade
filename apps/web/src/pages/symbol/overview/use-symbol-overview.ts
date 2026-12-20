import { symbolOverviewResponseSchema, type SymbolOverviewResponse } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../../../api/context";

const SESSION_REFRESH_MS = 60_000;

/** Computed figures of one symbol (BR-204); they change with each 15-minute bar of the session. */
export function useSymbolOverview(symbol: string) {
  const api = useApi();
  return useQuery<SymbolOverviewResponse>({
    queryKey: ["symbol-overview", symbol],
    queryFn: async () =>
      symbolOverviewResponseSchema.parse(await api.send("GET", `/instruments/${encodeURIComponent(symbol)}/overview`)),
    refetchInterval: (query) => (query.state.data?.inSession === true ? SESSION_REFRESH_MS : false),
  });
}
