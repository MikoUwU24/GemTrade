import { useCallback, useSyncExternalStore } from "react";

import type { SessionState } from "./market-store";
import { useRealtime } from "./RealtimeProvider";

export function useSession(): SessionState {
  const { store } = useRealtime();
  const subscribeStore = useCallback(
    (onStoreChange: () => void) => store.subscribeSession(onStoreChange),
    [store],
  );
  const getSnapshot = useCallback(() => store.getSession(), [store]);
  return useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot);
}
