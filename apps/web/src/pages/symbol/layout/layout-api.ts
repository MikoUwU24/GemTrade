import { chartLayoutResponseSchema, type ChartLayout, type ChartLayoutResponse } from "@gemtrade/contracts";

import { ApiError, type ApiClient } from "../../../api/client";

const layoutPath = (symbol: string) => `/chart-layouts/${encodeURIComponent(symbol)}`;

export async function fetchChartLayout(api: ApiClient, symbol: string, userId: string): Promise<ChartLayoutResponse | null> {
  try {
    return chartLayoutResponseSchema.parse(await api.send("GET", layoutPath(symbol), { headers: { "X-Expected-User": userId } }));
  } catch (error) {
    if (error instanceof ApiError && error.code === "CHART_LAYOUT_NOT_FOUND") return null;
    throw error;
  }
}

interface LayoutWrite {
  readonly layout: ChartLayout;
  readonly version: number | null;
  readonly userId: string;
}

export async function putChartLayout(api: ApiClient, symbol: string, { layout, version, userId }: LayoutWrite) {
  const options = { body: layout, headers: { "X-Expected-User": userId, ...(version === null ? {} : { "If-Match": `"${version}"` }) } };
  return chartLayoutResponseSchema.parse(await api.send("PUT", layoutPath(symbol), options));
}
