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

export interface BlogListFilter {
  readonly category?: BlogCategory | undefined;
  readonly symbol?: string;
  readonly kind?: "community" | undefined;
  readonly sort?: "popular" | undefined;
  /** Public id of a community author. */
  readonly author?: string | undefined;
}

/** Query string in a fixed key order (kind, sort, author, category, symbol, limit, cursor). */
function blogListPath(filter: BlogListFilter, page: { readonly limit: number; readonly cursor?: string }): string {
  const params = new URLSearchParams();
  if (filter.kind !== undefined) params.set("kind", filter.kind);
  if (filter.sort !== undefined) params.set("sort", filter.sort);
  if (filter.author !== undefined) params.set("author", filter.author);
  if (filter.category !== undefined) params.set("category", filter.category);
  if (filter.symbol !== undefined) params.set("symbol", filter.symbol);
  params.set("limit", String(page.limit));
  if (page.cursor !== undefined) params.set("cursor", page.cursor);
  return `/blog/posts?${params.toString()}`;
}

export function useBlogFeed(filter: BlogListFilter) {
  const api = useApi();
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

export function useRelatedCommunityPosts(symbol: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["blog", "related-community", symbol],
    queryFn: async () =>
      blogListResponseSchema.parse(await api.send("GET", blogListPath({ kind: "community", symbol }, { limit: RELATED_POSTS_COUNT }))).items,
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
