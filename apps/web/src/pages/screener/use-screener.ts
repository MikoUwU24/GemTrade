import type { SavedScreenWrite, ScreenQuery } from "@gemtrade/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useApi } from "../../api/context";
import { createScreenerApi } from "./screener-api";

const SAVED_SCREENS_QUERY_KEY = ["saved-screens"] as const;

export function useScreenerApi() {
  const client = useApi();
  return useMemo(() => createScreenerApi(client), [client]);
}

export function useScreenerFields() {
  const api = useScreenerApi();
  return useQuery({
    queryKey: ["screener", "fields"],
    queryFn: api.getFields,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useScreenerPresets() {
  const api = useScreenerApi();
  return useQuery({
    queryKey: ["screener", "presets"],
    queryFn: api.getPresets,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useScreenerRun(query: ScreenQuery) {
  const api = useScreenerApi();
  return useQuery({
    queryKey: ["screener", "run", query],
    queryFn: () => api.runScreen(query),
    placeholderData: keepPreviousData,
  });
}

export function useSavedScreens(enabled: boolean) {
  const api = useScreenerApi();
  return useQuery({
    queryKey: SAVED_SCREENS_QUERY_KEY,
    queryFn: api.listSavedScreens,
    enabled,
  });
}

export function useSavedScreenMutations() {
  const api = useScreenerApi();
  const queryClient = useQueryClient();

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: SAVED_SCREENS_QUERY_KEY });

  const createMutation = useMutation({
    mutationFn: (write: SavedScreenWrite) => api.createSavedScreen(write),
    onSuccess: invalidate,
  });

  const updateMutation = useMutation({
    mutationFn: (input: { readonly id: string; readonly write: SavedScreenWrite }) =>
      api.updateSavedScreen(input.id, input.write),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteSavedScreen(id),
    onSuccess: invalidate,
  });

  return { createMutation, updateMutation, deleteMutation };
}
