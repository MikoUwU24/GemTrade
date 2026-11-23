import type { Me } from "@gemtrade/contracts";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAuthApi } from "./auth-api";

export const ME_QUERY_KEY = ["me"] as const;
const USER_DATA_QUERY_KEYS = [["watchlists"], ["sessions"]] as const;
const ME_STALE_MS = 60_000;

export function useMe(): { me: Me | null; isLoading: boolean } {
  const auth = useAuthApi();
  const { data, isLoading } = useQuery({
    queryKey: ME_QUERY_KEY,
    queryFn: auth.getMe,
    staleTime: ME_STALE_MS,
  });
  return { me: data ?? null, isLoading };
}

/** After sign-in/out or deletion: drop the other user's cached data and re-ask who is signed in. */
export async function refreshIdentity(queryClient: QueryClient): Promise<void> {
  for (const queryKey of USER_DATA_QUERY_KEYS) queryClient.removeQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
}

export function useRefreshIdentity(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => refreshIdentity(queryClient);
}
