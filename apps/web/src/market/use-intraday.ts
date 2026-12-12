import { MARKET_TIME_ZONE, type BarsResponse } from "@gemtrade/contracts";
import { zonedDateString } from "@gemtrade/trading-core";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../api/context";

const INTRADAY_LIMIT = 60;
const REFRESH_MS = 60_000;

/** Closes of the latest session only: 60 five-minute bars can reach into the day before. */
export function lastSessionCloses(
  response: Pick<BarsResponse, "bars">,
  timeZone: string = MARKET_TIME_ZONE.vn,
): readonly number[] {
  const last = response.bars.at(-1);
  if (!last) return [];
  const day = zonedDateString(Number(last.time), timeZone);
  return response.bars
    .filter((bar) => zonedDateString(Number(bar.time), timeZone) === day)
    .map((bar) => bar.close);
}

const NO_CLOSES: readonly number[] = [];

export function useIntradayCloses(symbol: string, enabled: boolean): readonly number[] {
  const api = useApi();
  const { data } = useQuery({
    queryKey: ["intraday", symbol],
    queryFn: () => api.getBars({ symbol, tf: "5m", limit: INTRADAY_LIMIT }),
    select: (response) => lastSessionCloses(response, MARKET_TIME_ZONE.vn),
    enabled,
    refetchInterval: REFRESH_MS,
  });
  return data ?? NO_CLOSES;
}
