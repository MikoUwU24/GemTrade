import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { createMarketStore, type MarketStore } from "./market-store";
import { createWsClient, type WsClient } from "./ws-client";

export interface RealtimeContextValue {
  readonly client: WsClient | null;
  readonly store: MarketStore;
}

const fallbackStore = createMarketStore();
const RealtimeContext = createContext<RealtimeContextValue>({
  client: null,
  store: fallbackStore,
});

function defaultWsUrl(): string {
  const protocol = globalThis.location?.protocol === "https:" ? "wss:" : "ws:";
  const host = globalThis.location?.host || "localhost:5173";
  return `${protocol}//${host}/ws?v=1`;
}

export interface RealtimeProviderProperties {
  readonly client?: WsClient;
  readonly store?: MarketStore;
  readonly children: ReactNode;
}

export function RealtimeProvider({ client, store, children }: RealtimeProviderProperties) {
  const activeStore = useMemo(() => store ?? createMarketStore(), [store]);
  const [managedClient, setManagedClient] = useState<WsClient | null>(null);

  useEffect(() => {
    if (client !== undefined || store !== undefined) return;
    const created = createWsClient({ url: defaultWsUrl(), store: activeStore });
    setManagedClient(created);
    return () => {
      created.close();
    };
  }, [client, store, activeStore]);

  const activeClient = client ?? managedClient;
  const value = useMemo(
    () => ({ client: activeClient, store: activeStore }),
    [activeClient, activeStore],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  return useContext(RealtimeContext);
}
