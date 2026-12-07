import {
  backtestCreateResponseSchema,
  backtestRunListSchema,
  type BacktestSpec,
  type SavedScreen,
  type ScreenQuery,
} from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useApi } from "../../api/context";
import { useWatchlists } from "../../watchlist/use-watchlists";
import { useSavedScreens } from "../screener/use-screener";

const BACKTESTS_PATH = "/backtests";
const BACKTESTS_QUERY_KEY = ["backtests"] as const;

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
  });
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
