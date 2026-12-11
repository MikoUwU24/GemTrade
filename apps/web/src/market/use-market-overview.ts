import {
  marketMetaResponseSchema,
  volumeSpikesResponseSchema,
  type MarketGroup,
  type VolumeSpikesResponse,
} from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useApi } from "../api/context";
import type { SymbolMeta } from "./industry-treemap";

const META_STALE_MS = 600_000;
/** BR-120: the overview refreshes at most every 5 seconds. */
const SPIKES_REFRESH_MS = 5_000;

/** Industry and issue shares for the heatmap (R7). */
export function useMarketMeta(group: MarketGroup): ReadonlyMap<string, SymbolMeta> {
  const api = useApi();
  const query = useQuery({
    queryKey: ["market", "meta", group],
    queryFn: async () => marketMetaResponseSchema.parse(await api.send("GET", `/market/meta?group=${group}`)),
    staleTime: META_STALE_MS,
  });
  return useMemo(
    () => new Map((query.data?.symbols ?? []).map((row) => [row.symbol, { industry: row.industry, issueShares: row.issueShares }])),
    [query.data],
  );
}

export function useVolumeSpikes(group: MarketGroup, enabled: boolean) {
  const api = useApi();
  return useQuery<VolumeSpikesResponse>({
    queryKey: ["market", "volume-spikes", group],
    queryFn: async () => volumeSpikesResponseSchema.parse(await api.send("GET", `/market/volume-spikes?group=${group}`)),
    refetchInterval: SPIKES_REFRESH_MS,
    enabled,
  });
}
