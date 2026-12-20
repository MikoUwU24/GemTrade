import type { Me } from "@gemtrade/contracts";
import { useCallback } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRealtime } from "../realtime/RealtimeProvider";
import { useAuthApi } from "./auth-api";

export const ME_QUERY_KEY = ["me"] as const;
const USER_DATA_QUERY_KEYS = [
  ["watchlists"],
  ["chart-layout"],
  ["sessions"],
  ["trading"],
  ["notifications"],
  ["notification-settings"],
  ["alerts"],
  ["saved-screens"],
  ["dashboard-layout"],
  ["performance"],
  ["backtests"],
  ["seasons", "me"],
  ["seasons", "standings"],
  ["user-settings"],
  ["admin"],
  ["my-posts"],
  ["blog", "me"],
  ["blog", "comments"],
] as const;
const ME_STALE_MS = 60_000;

interface MeState {
  readonly me: Me | null;
  readonly isLoading: boolean;
  /** The lookup itself failed (5xx / network); says nothing about being signed in. */
  readonly hasFailed: boolean;
  readonly retry: () => void;
}

export function useMe(): MeState {
  const auth = useAuthApi();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ME_QUERY_KEY,
    queryFn: auth.getMe,
    staleTime: ME_STALE_MS,
  });
  const retry = useCallback(() => void refetch(), [refetch]);
  return { me: data ?? null, isLoading, hasFailed: isError && data === undefined, retry };
}

/** After sign-in/out or deletion: drop the other user's cached data and re-ask who is signed in. */
export async function refreshIdentity(queryClient: QueryClient): Promise<void> {
  for (const queryKey of USER_DATA_QUERY_KEYS) queryClient.removeQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
}

export function useRefreshIdentity(): () => Promise<void> {
  const queryClient = useQueryClient();
  const { client } = useRealtime();
  return async () => {
    await refreshIdentity(queryClient);
    client?.reconnect();
  };
}
