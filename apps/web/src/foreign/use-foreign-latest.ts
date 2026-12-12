import { FOREIGN_LATEST_MAX_SYMBOLS, foreignLatestResponseSchema, type ForeignFlow } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useApi } from "../api/context";

export const FOREIGN_POLL_MS = 15_000;
const EMPTY: ReadonlyMap<string, ForeignFlow> = new Map();

/** R6: today's foreign snapshot for the given symbols (first 100), polled every 15 s while mounted. */
export function useForeignLatest(symbols: readonly string[]): ReadonlyMap<string, ForeignFlow> {
  const api = useApi();
  const requested = useMemo(() => symbols.slice(0, FOREIGN_LATEST_MAX_SYMBOLS), [symbols]);
  const query = useQuery({
    queryKey: ["foreign", "latest", requested.join(",")],
    queryFn: async () => {
      const params = new URLSearchParams({ symbols: requested.join(",") });
      const { items } = foreignLatestResponseSchema.parse(await api.send("GET", `/market/foreign/latest?${params.toString()}`));
      return new Map(items.map((item) => [item.symbol, item]));
    },
    enabled: requested.length > 0,
    refetchInterval: FOREIGN_POLL_MS,
    placeholderData: (previous) => previous,
  });
  return query.data ?? EMPTY;
}
