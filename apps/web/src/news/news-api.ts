import {
  newsListResponseSchema,
  newsRegionsResponseSchema,
  type NewsListResponse,
  type NewsRegion,
} from "@gemtrade/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useApi } from "../api/context";

const NEWS_PAGE_SIZE = 20;

export interface NewsFilter {
  readonly region: NewsRegion;
  readonly source?: string;
  readonly symbol?: string;
  readonly watchlist?: boolean;
}

/** Query string in a fixed key order (region, source, symbol, watchlist, limit, cursor). */
function newsListPath(filter: NewsFilter, page: { readonly limit: number; readonly cursor?: string }): string {
  const params = new URLSearchParams({ region: filter.region });
  if (filter.source !== undefined) params.set("source", filter.source);
  if (filter.symbol !== undefined) params.set("symbol", filter.symbol);
  if (filter.watchlist === true) params.set("watchlist", "true");
  params.set("limit", String(page.limit));
  if (page.cursor !== undefined) params.set("cursor", page.cursor);
  return `/news?${params.toString()}`;
}

export function useNewsFeed(filter: NewsFilter) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: ["news", "feed", filter],
    queryFn: async ({ pageParam }): Promise<NewsListResponse> =>
      newsListResponseSchema.parse(
        await api.send("GET", newsListPath(filter, { limit: NEWS_PAGE_SIZE, ...(pageParam === undefined ? {} : { cursor: pageParam }) })),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

/** A short list for the home block, the symbol page and the dashboard widget. */
export function useLatestNews(filter: NewsFilter, limit: number) {
  const api = useApi();
  return useQuery<NewsListResponse>({
    queryKey: ["news", "latest", filter, limit],
    queryFn: async () => newsListResponseSchema.parse(await api.send("GET", newsListPath(filter, { limit }))),
  });
}

export function useNewsRegions() {
  const api = useApi();
  return useQuery({
    queryKey: ["news", "regions"],
    queryFn: async () => newsRegionsResponseSchema.parse(await api.send("GET", "/news/regions")).regions,
  });
}
