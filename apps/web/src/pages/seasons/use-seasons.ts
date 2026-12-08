import {
  meSeasonEntrySchema,
  meSeasonsResponseSchema,
  seasonListSchema,
  seasonSchema,
  seasonStandingsResponseSchema,
  type MeSeasonEntry,
  type MeSeasonSummary,
  type Season,
  type SeasonAccountKind,
  type SeasonStandingsResponse,
  type SeasonStatus,
} from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../api/context";

const PERCENT_DECIMALS = 2;
const ZERO_ROUNDING_THRESHOLD = 0.000_05;

const SIGNED_PERCENT_FORMATTER = new Intl.NumberFormat("vi-VN", {
  style: "percent",
  minimumFractionDigits: PERCENT_DECIMALS,
  maximumFractionDigits: PERCENT_DECIMALS,
  signDisplay: "exceptZero",
});

const UNSIGNED_PERCENT_FORMATTER = new Intl.NumberFormat("vi-VN", {
  style: "percent",
  minimumFractionDigits: PERCENT_DECIMALS,
  maximumFractionDigits: PERCENT_DECIMALS,
});

const publicSeasonOrderSchema = z.object({
  id: z.uuid(),
  symbol: z.string(),
  side: z.string(),
  orderType: z.string(),
  quantity: z.int().positive(),
  filledQuantity: z.int().nonnegative(),
  limitPrice: z.int().nullable(),
  priceScale: z.int().nonnegative(),
  status: z.string(),
  createdAt: z.iso.datetime(),
});

const publicSeasonOrdersResponseSchema = z.object({
  seasonId: z.uuid(),
  rank: z.int().positive(),
  orders: z.array(publicSeasonOrderSchema),
});

export type PublicSeasonOrder = z.infer<typeof publicSeasonOrderSchema>;
export type PublicSeasonOrdersResponse = z.infer<typeof publicSeasonOrdersResponseSchema>;

export const SEASON_STATUS_LABELS: Readonly<Record<SeasonStatus, string>> = {
  upcoming: "Sắp diễn ra",
  running: "Đang diễn ra",
  finished: "Đã kết thúc",
  cancelled: "Đã hủy",
};

export const SEASON_KIND_LABELS: Readonly<Record<SeasonAccountKind, string>> = {
  base: "Cơ sở",
  derivatives: "Phái sinh",
};

const SEASONS_QUERY_KEYS = {
  list: ["seasons", "list"] as const,
  detail: (seasonId: string) => ["seasons", "detail", seasonId] as const,
  standings: (seasonId: string) => ["seasons", "standings", seasonId] as const,
  topOrders: (seasonId: string, rank: number) => ["seasons", "top-orders", seasonId, rank] as const,
  me: ["seasons", "me"] as const,
};

const TRADING_ACCOUNTS_QUERY_KEY = ["trading", "accounts"] as const;

export function formatIsoDateVn(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  if (!year || !month || !day) return isoDate;
  return `${day}/${month}/${year}`;
}

function formatPercentRatioVn(ratio: number, signed: boolean): string {
  const normalized = Math.abs(ratio) < ZERO_ROUNDING_THRESHOLD ? 0 : ratio;
  return (signed ? SIGNED_PERCENT_FORMATTER : UNSIGNED_PERCENT_FORMATTER).format(normalized);
}

export function formatSignedPercentVn(ratio: number): string {
  return formatPercentRatioVn(ratio, true);
}

export function formatPercentVn(ratio: number): string {
  return formatPercentRatioVn(ratio, false);
}

export function useSeasons() {
  const api = useApi();
  return useQuery<readonly Season[]>({
    queryKey: SEASONS_QUERY_KEYS.list,
    queryFn: async () => seasonListSchema.parse(await api.send("GET", "/seasons")).seasons,
  });
}

export function useSeason(seasonId: string) {
  const api = useApi();
  return useQuery<Season>({
    queryKey: SEASONS_QUERY_KEYS.detail(seasonId),
    queryFn: async () => seasonSchema.parse(await api.send("GET", `/seasons/${seasonId}`)),
  });
}

export function useSeasonStandings(seasonId: string) {
  const api = useApi();
  return useQuery<SeasonStandingsResponse>({
    queryKey: SEASONS_QUERY_KEYS.standings(seasonId),
    queryFn: async () =>
      seasonStandingsResponseSchema.parse(await api.send("GET", `/seasons/${seasonId}/standings`)),
  });
}

export function useTopStandingOrders(seasonId: string, rank: number | null) {
  const api = useApi();
  return useQuery<PublicSeasonOrdersResponse>({
    queryKey: SEASONS_QUERY_KEYS.topOrders(seasonId, rank ?? 0),
    queryFn: async () =>
      publicSeasonOrdersResponseSchema.parse(
        await api.send("GET", `/seasons/${seasonId}/standings/${rank}/orders`),
      ),
    enabled: rank !== null,
  });
}

export function useMySeasons(enabled: boolean) {
  const api = useApi();
  return useQuery<readonly MeSeasonSummary[]>({
    queryKey: SEASONS_QUERY_KEYS.me,
    queryFn: async () => meSeasonsResponseSchema.parse(await api.send("GET", "/me/seasons")).entries,
    enabled,
  });
}

export function useJoinSeason(seasonId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<MeSeasonEntry>({
    mutationFn: async () =>
      meSeasonEntrySchema.parse(await api.send("POST", `/seasons/${seasonId}/entries`)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SEASONS_QUERY_KEYS.me });
      void queryClient.invalidateQueries({ queryKey: TRADING_ACCOUNTS_QUERY_KEY });
    },
  });
}
