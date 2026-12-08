import {
  dashboardLayoutSchema,
  performanceResultSchema,
  type DashboardLayout,
  type PerformanceQuery,
  type PerformanceResult,
} from "@gemtrade/contracts";
import type { ApiClient } from "../../api/client";

export interface DashboardApi {
  getLayout(): Promise<DashboardLayout>;
  saveLayout(layout: DashboardLayout): Promise<DashboardLayout>;
  getPerformance(query: PerformanceQuery): Promise<PerformanceResult>;
}

const LAYOUT_PATH = "/dashboard/layout";

function buildPerformancePath(query: PerformanceQuery): string {
  const params = new URLSearchParams({
    account: query.account,
    range: query.range,
    benchmark: query.benchmark,
  });
  if (query.accountId !== undefined) {
    params.set("accountId", query.accountId);
  }
  return `/performance?${params.toString()}`;
}

export function createDashboardApi(client: ApiClient): DashboardApi {
  return {
    getLayout: async () => dashboardLayoutSchema.parse(await client.send("GET", LAYOUT_PATH)),
    saveLayout: async (layout) =>
      dashboardLayoutSchema.parse(await client.send("PUT", LAYOUT_PATH, { body: layout })),
    getPerformance: async (query) =>
      performanceResultSchema.parse(await client.send("GET", buildPerformancePath(query))),
  };
}
