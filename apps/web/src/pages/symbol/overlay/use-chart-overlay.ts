import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useMe } from "../../../auth/use-me";
import { useRealtime } from "../../../realtime/RealtimeProvider";
import { useAccounts } from "../../../trading/use-trading";
import { useTradingApi } from "../../../trading/trading-api";

export function useChartOverlay(symbol: string, kind: string | undefined) {
  const { me } = useMe();
  const accounts = useAccounts(Boolean(me));
  const accountKind = kind === "future" ? "derivatives" : "base";
  const accountId = accounts.data
    ?.filter((account) => account.kind === accountKind && account.purpose === "personal")
    .sort((left, right) => right.periodNo - left.periodNo)[0]?.id;
  const api = useTradingApi();
  const queryClient = useQueryClient();
  const { client } = useRealtime();
  const queryKey = ["chart-overlay", me?.id, accountId, symbol] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => api.getChartOverlay({ accountId: accountId!, symbol }),
    enabled: Boolean(me && accountId && symbol),
  });

  useEffect(() => {
    if (!client || !me || !accountId) return;
    const unsubscribe = client.subscribe([`user:${me.id}`]);
    const invalidate = () => { void queryClient.invalidateQueries({ queryKey }); };
    const event = client.onEvent("order_changed", invalidate);
    const notification = client.onEvent("notification", invalidate);
    const reconnect = client.onReconnect(invalidate);
    return () => { unsubscribe(); event(); notification(); reconnect(); };
  }, [client, me?.id, accountId, symbol, queryClient]);

  return { overlay: query.data, accountId };
}
