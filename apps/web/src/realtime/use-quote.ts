import type { Quote } from "@gemtrade/contracts";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { useRealtime } from "./RealtimeProvider";

const INDEX_SYMBOLS: ReadonlySet<string> = new Set(["VNINDEX", "VN30", "HNX", "UPCOM", "HNX30"]);

export function quoteChannelFor(symbol: string): string {
  return INDEX_SYMBOLS.has(symbol) ? `idx:${symbol}` : `q:${symbol}`;
}

export function useQuote(symbol: string, options: { readonly subscribe?: boolean } = {}): Quote | undefined {
  const { client, store } = useRealtime();
  const shouldSubscribe = options.subscribe ?? true;

  useEffect(() => {
    if (!client || !shouldSubscribe || symbol === "") return;
    return client.subscribe([quoteChannelFor(symbol)]);
  }, [client, symbol, shouldSubscribe]);

  const subscribeStore = useCallback(
    (onStoreChange: () => void) => store.subscribe(symbol, onStoreChange),
    [store, symbol],
  );
  const getSnapshot = useCallback(() => store.getQuote(symbol), [store, symbol]);

  return useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot);
}
