import {
  blogAuthorSchema,
  blogCommentListSchema,
  blogViewerStateSchema,
  type BlogCommentList,
  type BlogReportCreate,
  type BlogViewerState,
} from "@gemtrade/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../api/context";
import { useMe } from "../../auth/use-me";

const postPath = (slug: string) => `/blog/posts/${encodeURIComponent(slug)}`;
const viewerKey = (slug: string) => ["blog", "me", slug] as const;
const commentsKey = (slug: string) => ["blog", "comments", slug] as const;

export function useBlogAuthor(publicId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["blog", "author", publicId],
    queryFn: async () => blogAuthorSchema.parse(await api.send("GET", `/blog/authors/${encodeURIComponent(publicId)}`)),
  });
}

/** The signed-in reader's own like; asked apart from the post, which is cached for everyone. */
export function useViewerState(slug: string) {
  const api = useApi();
  const { me } = useMe();
  return useQuery({
    queryKey: viewerKey(slug),
    queryFn: async () => blogViewerStateSchema.parse(await api.send("GET", `${postPath(slug)}/me`)),
    enabled: me?.emailVerified === true,
  });
}

export function useSetLike(slug: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<BlogViewerState, Error, boolean>({
    mutationFn: async (liked) => blogViewerStateSchema.parse(await api.send(liked ? "PUT" : "DELETE", `${postPath(slug)}/like`)),
    onSuccess: (state) => queryClient.setQueryData(viewerKey(slug), state),
  });
}

export function useComments(slug: string) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: commentsKey(slug),
    queryFn: async ({ pageParam }): Promise<BlogCommentList> => {
      const cursor = pageParam === undefined ? "" : `?cursor=${encodeURIComponent(pageParam)}`;
      return blogCommentListSchema.parse(await api.send("GET", `${postPath(slug)}/comments${cursor}`));
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export type CommentChange =
  | { readonly kind: "create"; readonly body: string; readonly parentId: string | null }
  | { readonly kind: "edit"; readonly id: string; readonly body: string }
  | { readonly kind: "delete"; readonly id: string };

export function useChangeComment(slug: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<void, Error, CommentChange>({
    mutationFn: async (change) => {
      switch (change.kind) {
        case "create": {
          await api.send("POST", `${postPath(slug)}/comments`, { body: { body: change.body, parentId: change.parentId } });
          break;
        }
        case "edit": {
          await api.send("PATCH", `/blog/comments/${change.id}`, { body: { body: change.body } });
          break;
        }
        case "delete": {
          await api.send("DELETE", `/blog/comments/${change.id}`);
          break;
        }
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commentsKey(slug) }),
  });
}

export function useReport() {
  const api = useApi();
  return useMutation<void, Error, BlogReportCreate>({
    mutationFn: async (report) => {
      await api.send("POST", "/blog/reports", { body: report });
    },
  });
}
