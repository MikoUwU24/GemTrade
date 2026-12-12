import {
  blogListResponseSchema,
  blogPostPublicSchema,
  type BlogCategory,
  type BlogListResponse,
} from "@gemtrade/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useApi } from "../../api/context";

const BLOG_PAGE_SIZE = 20;
const RELATED_POSTS_COUNT = 5;
const HOME_POSTS_COUNT = 3;

interface BlogListFilter {
  readonly category?: BlogCategory;
  readonly symbol?: string;
}

/** Query string in a fixed key order (category, symbol, limit, cursor). */
function blogListPath(filter: BlogListFilter, page: { readonly limit: number; readonly cursor?: string }): string {
  const params = new URLSearchParams();
  if (filter.category !== undefined) params.set("category", filter.category);
  if (filter.symbol !== undefined) params.set("symbol", filter.symbol);
  params.set("limit", String(page.limit));
  if (page.cursor !== undefined) params.set("cursor", page.cursor);
  return `/blog/posts?${params.toString()}`;
}

export function useBlogFeed(category: BlogCategory | undefined) {
  const api = useApi();
  const filter = category === undefined ? {} : { category };
  return useInfiniteQuery({
    queryKey: ["blog", "feed", filter],
    queryFn: async ({ pageParam }): Promise<BlogListResponse> =>
      blogListResponseSchema.parse(
        await api.send("GET", blogListPath(filter, { limit: BLOG_PAGE_SIZE, ...(pageParam === undefined ? {} : { cursor: pageParam }) })),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export function useRelatedPosts(symbol: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["blog", "related", symbol],
    queryFn: async () =>
      blogListResponseSchema.parse(await api.send("GET", blogListPath({ symbol }, { limit: RELATED_POSTS_COUNT }))).items,
  });
}

/** The newest published posts of every category, for the home page block. */
export function useLatestPosts() {
  const api = useApi();
  return useQuery({
    queryKey: ["blog", "latest"],
    queryFn: async () => blogListResponseSchema.parse(await api.send("GET", blogListPath({}, { limit: HOME_POSTS_COUNT }))).items,
  });
}

export function useBlogPost(slug: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["blog", "post", slug],
    queryFn: async () => blogPostPublicSchema.parse(await api.send("GET", `/blog/posts/${encodeURIComponent(slug)}`)),
  });
}
