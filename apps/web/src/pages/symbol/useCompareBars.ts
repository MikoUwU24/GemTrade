import type { Timeframe } from "@gemtrade/contracts";
import { useQueries } from "@tanstack/react-query";
import { useCallback } from "react";

import { useApi } from "../../api/context";
import { toCandles } from "../../chart-data";
import type { CompareCandles } from "../../chart-data/compare";
import { barsQuery } from "./useBars";

export function useCompareBars(symbols: readonly string[], timeframe: Timeframe, limit: number): CompareCandles[] {
  const api = useApi();
  const combine = useCallback((results: readonly { data: Awaited<ReturnType<typeof api.getBars>> | undefined }[]) =>
    results.flatMap(({ data }) => data ? [{ symbol: data.symbol, candles: toCandles(data.bars, data.priceScale) }] : []), []);
  return useQueries({ queries: symbols.map((symbol) => barsQuery(api, { symbol, tf: timeframe, limit })), combine });
}
