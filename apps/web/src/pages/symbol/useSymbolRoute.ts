import type { IndicatorParams, Timeframe } from "@gemtrade/contracts";
import { getRouteApi } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { formatInd, parseInd } from "../../chart-data";

const symbolRouteApi = getRouteApi("/symbol/$symbol");

/** URL is the single source of truth for symbol, timeframe and active indicators. */
export function useSymbolRoute() {
  const { symbol } = symbolRouteApi.useParams();
  const { tf, ind } = symbolRouteApi.useSearch();
  const navigate = symbolRouteApi.useNavigate();
  const indicators = useMemo(() => parseInd(ind), [ind]);

  const setTimeframe = useCallback(
    (next: Timeframe) => navigate({ search: (previous) => ({ ...previous, tf: next }) }),
    [navigate],
  );
  const setIndicators = useCallback(
    (next: readonly IndicatorParams[]) => navigate({ search: (previous) => ({ ...previous, ind: formatInd(next) }) }),
    [navigate],
  );

  return { symbol: symbol.toUpperCase(), tf, indicators, setTimeframe, setIndicators };
}
