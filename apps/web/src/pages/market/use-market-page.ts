import {
  marketBoardResponseSchema,
  marketOverviewResponseSchema,
  type InternationalMarket,
  type MarketBoardQuery,
  type MarketBoardResponse,
  type MarketOverviewResponse,
} from "@gemtrade/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useApi } from "../../api/context";

const SESSION_REFRESH_MS = 60_000;

/** Delayed bars arrive every 15 minutes, so a minute is often enough; a closed market does not change. */
export function useMarketOverview(market: InternationalMarket) {
  const api = useApi();
  return useQuery<MarketOverviewResponse>({
    queryKey: ["market-page", "overview", market],
    queryFn: async () => marketOverviewResponseSchema.parse(await api.send("GET", `/market/${market}/overview`)),
    refetchInterval: (query) => (query.state.data?.inSession === true ? SESSION_REFRESH_MS : false),
  });
}

function boardPath(market: InternationalMarket, query: MarketBoardQuery): string {
  const params = new URLSearchParams({ sort: query.sort, dir: query.dir });
  if (query.sector !== undefined) params.set("sector", query.sector);
  params.set("page", String(query.page));
  return `/market/${market}/board?${params.toString()}`;
}

export function useMarketBoard(input: {
  readonly market: InternationalMarket;
  readonly query: MarketBoardQuery;
  readonly inSession: boolean;
}) {
  const { market, query, inSession } = input;
  const api = useApi();
  return useQuery<MarketBoardResponse>({
    queryKey: ["market-page", "board", market, query],
    queryFn: async () => marketBoardResponseSchema.parse(await api.send("GET", boardPath(market, query))),
    placeholderData: keepPreviousData,
    refetchInterval: inSession ? SESSION_REFRESH_MS : false,
  });
}
