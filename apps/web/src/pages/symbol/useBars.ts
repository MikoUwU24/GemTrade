import type { BarsResponse, Timeframe } from "@gemtrade/contracts";
import { keepPreviousData, useQuery, type Query } from "@tanstack/react-query";
import { useApi } from "../../api/context";

type BarsKey = readonly ["bars", string, Timeframe, number];

// A larger `limit` for the same symbol+tf only extends history, so keep the old bars on screen;
// a different symbol or timeframe must never flash the previous series.
function keepWhenOnlyLimitChanged(
  previous: BarsResponse | undefined,
  previousQuery: Query<BarsResponse, Error, BarsResponse, BarsKey> | undefined,
  current: { symbol: string; tf: Timeframe },
): BarsResponse | undefined {
  const [, previousSymbol, previousTf] = previousQuery?.queryKey ?? [];
  const isSameSeries = previousSymbol === current.symbol && previousTf === current.tf;
  return isSameSeries ? keepPreviousData(previous) : undefined;
}

export function useBars(symbol: string, tf: Timeframe, limit: number) {
  const api = useApi();
  const queryKey: BarsKey = ["bars", symbol, tf, limit];
  return useQuery({
    queryKey,
    queryFn: () => api.getBars({ symbol, tf, limit }),
    placeholderData: (previous, previousQuery) => keepWhenOnlyLimitChanged(previous, previousQuery, { symbol, tf }),
  });
}
