import type { BarsResponse } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../api/context";

const INTRADAY_LIMIT = 60;
const REFRESH_MS = 60_000;
const VN_OFFSET_MS = 25_200_000;
const DAY_MS = 86_400_000;

function vnDay(time: string): number {
  return Math.floor((Number(time) + VN_OFFSET_MS) / DAY_MS);
}

/** Closes of the latest session only: 60 five-minute bars can reach into the day before. */
export function lastSessionCloses(response: Pick<BarsResponse, "bars">): readonly number[] {
  const last = response.bars.at(-1);
  if (!last) return [];
  const day = vnDay(last.time);
  return response.bars.filter((bar) => vnDay(bar.time) === day).map((bar) => bar.close);
}

const NO_CLOSES: readonly number[] = [];

export function useIntradayCloses(symbol: string, enabled: boolean): readonly number[] {
  const api = useApi();
  const { data } = useQuery({
    queryKey: ["intraday", symbol],
    queryFn: () => api.getBars({ symbol, tf: "5m", limit: INTRADAY_LIMIT }),
    select: lastSessionCloses,
    enabled,
    refetchInterval: REFRESH_MS,
  });
  return data ?? NO_CLOSES;
}
