import type { Me, Watchlist } from "@gemtrade/contracts";
import { useIsMutating, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ApiError } from "../api/client";
import { messageForError } from "../auth/error-messages";
import { ME_QUERY_KEY } from "../auth/use-me";
import { useToast } from "../components/Toaster";
import { useRealtime } from "../realtime/RealtimeProvider";
import { useWatchlistApi, type SaveWatchlistInput } from "./watchlist-api";

export const WATCHLISTS_QUERY_KEY = ["watchlists"] as const;
const SAVE_MUTATION_KEY = ["watchlists", "save"] as const;
const VERSION_CONFLICT_STATUS = 412;

/** Also the entry point for the `watchlist_changed` socket event (P2d). */
export function invalidateWatchlists(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: WATCHLISTS_QUERY_KEY });
}

export interface UseWatchlistsOptions {
  readonly userId?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export function useWatchlists(userIdOrOptions?: string | UseWatchlistsOptions) {
  const options: UseWatchlistsOptions =
    typeof userIdOrOptions === "string" ? { userId: userIdOrOptions } : (userIdOrOptions ?? {});
  const api = useWatchlistApi();
  const queryClient = useQueryClient();
  const { client } = useRealtime();
  const cachedMe = queryClient.getQueryData<Me | null>(ME_QUERY_KEY);
  const resolvedUserId = options.userId ?? (cachedMe?.emailVerified ? cachedMe.id : undefined);
  const previousUserIdReference = useRef<string | undefined>(resolvedUserId);

  useEffect(() => {
    if (!client) return;
    if (resolvedUserId !== undefined && previousUserIdReference.current !== resolvedUserId) {
      previousUserIdReference.current = resolvedUserId;
      client.reconnect();
    } else {
      previousUserIdReference.current = resolvedUserId;
    }
    const unsubChannel = resolvedUserId ? client.subscribe([`user:${resolvedUserId}`]) : undefined;
    const unsubEvent = client.onEvent("watchlist_changed", () => {
      void invalidateWatchlists(queryClient);
    });
    const unsubReconnect = client.onReconnect(() => {
      void invalidateWatchlists(queryClient);
    });
    return () => {
      unsubChannel?.();
      unsubEvent();
      unsubReconnect();
    };
  }, [client, queryClient, resolvedUserId]);

  return useQuery({
    queryKey: WATCHLISTS_QUERY_KEY,
    queryFn: api.list,
    enabled: options.enabled ?? true,
    refetchOnWindowFocus: true,
  });
}

function useReplaceInCache(): (saved: Watchlist) => void {
  const queryClient = useQueryClient();
  return (saved) =>
    queryClient.setQueryData<Watchlist[]>(WATCHLISTS_QUERY_KEY, (lists) =>
      lists?.map((list) => (list.id === saved.id ? saved : list)),
    );
}

/** Saves read the cached version; a second one before the first lands would send a stale If-Match. */
export function useIsSavingWatchlist(): boolean {
  return useIsMutating({ mutationKey: SAVE_MUTATION_KEY }) > 0;
}

export function useSaveWatchlist() {
  const api = useWatchlistApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const replaceInCache = useReplaceInCache();
  return useMutation({
    mutationKey: SAVE_MUTATION_KEY,
    mutationFn: (input: SaveWatchlistInput) => api.save(input),
    onSuccess: replaceInCache,
    onError: (error) => {
      // A stale version means another tab or device saved first: reload, never retry blindly.
      if (error instanceof ApiError && error.status === VERSION_CONFLICT_STATUS) {
        void invalidateWatchlists(queryClient);
      }
      toast(messageForError(error));
    },
  });
}

export function useCreateWatchlist() {
  const api = useWatchlistApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: api.create,
    onSuccess: () => invalidateWatchlists(queryClient),
    onError: (error) => toast(messageForError(error)),
  });
}
