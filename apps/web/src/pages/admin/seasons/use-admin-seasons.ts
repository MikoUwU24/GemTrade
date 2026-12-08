import {
  adminSeasonEntriesResponseSchema,
  meSeasonEntrySchema,
  seasonSchema,
  type AdminSeasonEntry,
  type DisqualifyRequest,
  type MeSeasonEntry,
  type Season,
  type SeasonWrite,
} from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../../api/context";

const SEASONS_QUERY_PREFIX = ["seasons"] as const;

function adminSeasonEntriesQueryKey(seasonId: string) {
  return ["admin", "seasons", seasonId, "entries"] as const;
}

export function useCreateSeason() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<Season, unknown, SeasonWrite>({
    mutationFn: async (body) => seasonSchema.parse(await api.send("POST", "/admin/seasons", { body })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SEASONS_QUERY_PREFIX });
    },
  });
}

export function useUpdateSeason() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<Season, unknown, { readonly seasonId: string; readonly body: SeasonWrite }>({
    mutationFn: async ({ seasonId, body }) =>
      seasonSchema.parse(await api.send("PUT", `/admin/seasons/${seasonId}`, { body })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SEASONS_QUERY_PREFIX });
    },
  });
}

export function useCancelSeason() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<Season, unknown, string>({
    mutationFn: async (seasonId) =>
      seasonSchema.parse(await api.send("POST", `/admin/seasons/${seasonId}/cancel`)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SEASONS_QUERY_PREFIX });
    },
  });
}

export function useAdminSeasonEntries(seasonId: string | null) {
  const api = useApi();
  return useQuery<readonly AdminSeasonEntry[]>({
    queryKey: adminSeasonEntriesQueryKey(seasonId ?? ""),
    queryFn: async () =>
      adminSeasonEntriesResponseSchema.parse(await api.send("GET", `/admin/seasons/${seasonId}/entries`)).entries,
    enabled: seasonId !== null,
  });
}

export function useDisqualifyParticipant(seasonId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<MeSeasonEntry, unknown, DisqualifyRequest>({
    mutationFn: async (body) =>
      meSeasonEntrySchema.parse(await api.send("POST", `/admin/seasons/${seasonId}/disqualify`, { body })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminSeasonEntriesQueryKey(seasonId) });
      void queryClient.invalidateQueries({ queryKey: SEASONS_QUERY_PREFIX });
    },
  });
}
