import { chartLayoutResponseSchema, type ChartLayout, type ChartLayoutResponse } from "@gemtrade/contracts";

import { ApiError, type ApiClient } from "../../../api/client";

const layoutPath = (symbol: string) => `/chart-layouts/${encodeURIComponent(symbol)}`;

export async function fetchChartLayout(api: ApiClient, symbol: string): Promise<ChartLayoutResponse | null> {
  try {
    return chartLayoutResponseSchema.parse(await api.send("GET", layoutPath(symbol)));
  } catch (error) {
    if (error instanceof ApiError && error.code === "CHART_LAYOUT_NOT_FOUND") return null;
    throw error;
  }
}

export async function putChartLayout(api: ApiClient, symbol: string, { layout, version }: { readonly layout: ChartLayout; readonly version: number | null }) {
  const options = version === null ? { body: layout } : { body: layout, headers: { "If-Match": `"${version}"` } };
  return chartLayoutResponseSchema.parse(await api.send("PUT", layoutPath(symbol), options));
}
