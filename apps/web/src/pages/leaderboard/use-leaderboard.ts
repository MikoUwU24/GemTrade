import {
  leaderboardResponseSchema,
  type LeaderboardRange,
  type LeaderboardResponse,
  type SeasonAccountKind,
} from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../../api/context";

export function useLeaderboard(range: LeaderboardRange, kind: SeasonAccountKind) {
  const api = useApi();
  return useQuery<LeaderboardResponse>({
    queryKey: ["leaderboard", range, kind],
    queryFn: async () =>
      leaderboardResponseSchema.parse(
        await api.send("GET", `/leaderboard?range=${range}&kind=${kind}`),
      ),
  });
}
