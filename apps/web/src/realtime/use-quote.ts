import type { Quote } from "@gemtrade/contracts";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { useRealtime } from "./RealtimeProvider";

export function useQuote(symbol: string, options: { readonly subscribe?: boolean } = {}): Quote | undefined {
  const { client, store } = useRealtime();
  const shouldSubscribe = options.subscribe ?? true;

  useEffect(() => {
    if (!client || !shouldSubscribe || symbol === "") return;
    return client.subscribe([`q:${symbol}`]);
  }, [client, symbol, shouldSubscribe]);

  const subscribeStore = useCallback(
    (onStoreChange: () => void) => store.subscribe(symbol, onStoreChange),
    [store, symbol],
  );
  const getSnapshot = useCallback(() => store.getQuote(symbol), [store, symbol]);

  return useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot);
}
