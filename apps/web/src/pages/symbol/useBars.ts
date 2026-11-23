import type { BarsResponse, Timeframe } from "@gemtrade/contracts";
import { keepPreviousData, useQuery, type Query } from "@tanstack/react-query";
import { ApiError } from "../../api/client";
import { useApi } from "../../api/context";

const MAX_RETRIES = 2;
const FIRST_SERVER_ERROR_STATUS = 500;

type BarsKey = readonly ["bars", string, Timeframe, number];

function shouldRetry(failureCount: number, error: Error): boolean {
  const isClientError = error instanceof ApiError && error.status < FIRST_SERVER_ERROR_STATUS;
  return !isClientError && failureCount < MAX_RETRIES;
}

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
    retry: shouldRetry,
    placeholderData: (previous, previousQuery) => keepWhenOnlyLimitChanged(previous, previousQuery, { symbol, tf }),
  });
}
