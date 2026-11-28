import type { Bar1m } from "@gemtrade/contracts";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import type { LiveBarState } from "./market-store";
import { useRealtime } from "./RealtimeProvider";

export function useLiveBar(symbol: string, enabled = true): LiveBarState | undefined {
  const { client, store } = useRealtime();

  useEffect(() => {
    if (!client || !enabled || symbol === "") return;
    return client.subscribe([`bar:${symbol}:1m`]);
  }, [client, symbol, enabled]);

  const subscribeStore = useCallback(
    (onStoreChange: () => void) => store.subscribeBar(symbol, onStoreChange),
    [store, symbol],
  );
  const getSnapshot = useCallback(() => store.getBar(symbol), [store, symbol]);

  return useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot);
}

/** Closed 1m bars the store has kept for `symbol` (no subscription of its own; pair with useLiveBar). */
export function useClosedBars(symbol: string): readonly Bar1m[] {
  const { store } = useRealtime();
  const subscribeStore = useCallback(
    (onStoreChange: () => void) => store.subscribeBar(symbol, onStoreChange),
    [store, symbol],
  );
  const getSnapshot = useCallback(() => store.getClosedBars(symbol), [store, symbol]);
  return useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot);
}
