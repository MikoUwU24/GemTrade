import {
  backtestCreateResponseSchema,
  backtestRunDetailSchema,
  backtestRunListSchema,
  type BacktestRunDetail,
  type BacktestSpec,
  type SavedScreen,
  type ScreenQuery,
} from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useApi } from "../../api/context";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { useWatchlists } from "../../watchlist/use-watchlists";
import { useSavedScreens } from "../screener/use-screener";

const BACKTESTS_PATH = "/backtests";
const BACKTESTS_QUERY_KEY = ["backtests"] as const;
const BACKTEST_POLL_INTERVAL_MS = 2000;

function backtestRunQueryKey(id: string) {
  return ["backtests", "detail", id] as const;
}

function isInProgressStatus(status: BacktestRunDetail["status"] | undefined): boolean {
  return status === "queued" || status === "running";
}

export type ValidSavedScreen = SavedScreen & {
  readonly query: ScreenQuery;
  readonly invalidReason: null;
};

function isValidSavedScreen(screen: SavedScreen): screen is ValidSavedScreen {
  return screen.invalidReason === null && screen.query !== null;
}

export function useBacktestRuns(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: BACKTESTS_QUERY_KEY,
    queryFn: async () => backtestRunListSchema.parse(await api.send("GET", BACKTESTS_PATH)).items,
    enabled,
    refetchInterval: (query) =>
      query.state.data?.some((run) => isInProgressStatus(run.status)) ? BACKTEST_POLL_INTERVAL_MS : false,
  });
}

export function useBacktestRun(id: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: backtestRunQueryKey(id),
    queryFn: async () =>
      backtestRunDetailSchema.parse(await api.send("GET", `${BACKTESTS_PATH}/${encodeURIComponent(id)}`)),
    enabled: enabled && id.length > 0,
    refetchInterval: (query) => (isInProgressStatus(query.state.data?.status) ? BACKTEST_POLL_INTERVAL_MS : false),
  });
}

/** Subscribes to `user:{userId}` notification WS events to refresh backtest runs immediately. StrictMode-safe. */
export function useBacktestRealtimeRefresh(userId: string | undefined, runId?: string): void {
  const queryClient = useQueryClient();
  const { client } = useRealtime();

  useEffect(() => {
    if (!client || !userId || (runId !== undefined && runId.length === 0)) return;
    const unsubChannel = client.subscribe([`user:${userId}`]);
    const refresh = () => {
      if (runId !== undefined) {
        void queryClient.invalidateQueries({ queryKey: backtestRunQueryKey(runId) });
      }
      void queryClient.invalidateQueries({ queryKey: BACKTESTS_QUERY_KEY });
    };
    const unsubNotification = client.onEvent("notification", refresh);
    const unsubBacktestDone = client.onEvent("backtest_done", refresh);
    const unsubReconnect = client.onReconnect(refresh);
    return () => {
      unsubChannel();
      unsubNotification();
      unsubBacktestDone();
      unsubReconnect();
    };
  }, [client, queryClient, runId, userId]);
}

export function useCreateBacktest() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (spec: BacktestSpec) =>
      backtestCreateResponseSchema.parse(await api.send("POST", BACKTESTS_PATH, { body: spec })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BACKTESTS_QUERY_KEY });
    },
  });
}

export function useBacktestUniverseOptions(enabled: boolean) {
  const watchlistsQuery = useWatchlists({ enabled });
  const savedScreensQuery = useSavedScreens(enabled);

  const watchlists = useMemo(() => watchlistsQuery.data ?? [], [watchlistsQuery.data]);
  const validScreens = useMemo(
    () => (savedScreensQuery.data ?? []).filter(isValidSavedScreen),
    [savedScreensQuery.data],
  );

  return {
    watchlists,
    validScreens,
    isLoadingWatchlists: watchlistsQuery.isLoading,
    isLoadingScreens: savedScreensQuery.isLoading,
  };
}
