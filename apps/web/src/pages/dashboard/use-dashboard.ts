import type { DashboardLayout, PerformanceQuery } from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useApi } from "../../api/context";
import { createDashboardApi } from "./dashboard-api";

const DASHBOARD_LAYOUT_QUERY_KEY = ["dashboard-layout"] as const;
const PERFORMANCE_QUERY_KEY = ["performance"] as const;

function useDashboardApi() {
  const client = useApi();
  return useMemo(() => createDashboardApi(client), [client]);
}

export function useDashboardLayout(enabled: boolean) {
  const api = useDashboardApi();
  return useQuery({
    queryKey: DASHBOARD_LAYOUT_QUERY_KEY,
    queryFn: api.getLayout,
    enabled,
  });
}

export function useSaveDashboardLayout() {
  const api = useDashboardApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (layout: DashboardLayout) => api.saveLayout(layout),
    onSuccess: (saved) => {
      queryClient.setQueryData<DashboardLayout>(DASHBOARD_LAYOUT_QUERY_KEY, saved);
    },
  });
}

export function usePerformance(query: PerformanceQuery, enabled: boolean) {
  const api = useDashboardApi();
  return useQuery({
    queryKey: [...PERFORMANCE_QUERY_KEY, query.account, query.accountId ?? null, query.range, query.benchmark],
    queryFn: () => api.getPerformance(query),
    enabled,
  });
}
