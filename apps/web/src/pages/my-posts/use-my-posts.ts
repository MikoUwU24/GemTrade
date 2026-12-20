import {
  BLOG_IMAGE_MAX_BYTES,
  blogImageResponseSchema,
  blogPreviewResponseSchema,
  myBlogListResponseSchema,
  myBlogPostSchema,
  type CommunityCategory,
  type MyBlogListResponse,
  type MyBlogPost,
  type MyBlogPostCreate,
  type MyBlogPostUpdate,
} from "@gemtrade/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { ApiError } from "../../api/client";
import { useApi } from "../../api/context";
import { reencodeImage } from "../../lib/reencode-image";

const MY_POSTS_KEY = ["my-posts"] as const;
const POSTS_PATH = "/me/blog/posts";
const HTTP_TOO_LARGE = 413;

export type MyPostAction = NonNullable<MyBlogPostUpdate["action"]>;

export function useMyPosts() {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: [...MY_POSTS_KEY, "list"],
    queryFn: async ({ pageParam }): Promise<MyBlogListResponse> => {
      const cursor = pageParam === undefined ? "" : `?cursor=${encodeURIComponent(pageParam)}`;
      return myBlogListResponseSchema.parse(await api.send("GET", `${POSTS_PATH}${cursor}`));
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export function useMyPost(id: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: [...MY_POSTS_KEY, "post", id],
    queryFn: async () => myBlogPostSchema.parse(await api.send("GET", `${POSTS_PATH}/${id ?? ""}`)),
    enabled: id !== null,
  });
}

export function useMyPreview(bodyMd: string) {
  const api = useApi();
  return useQuery({
    queryKey: [...MY_POSTS_KEY, "preview", bodyMd],
    queryFn: async () => blogPreviewResponseSchema.parse(await api.send("POST", "/me/blog/preview", { body: { bodyMd } })).html,
    enabled: bodyMd.trim().length > 0,
  });
}

/** Creates or updates the post without changing whether it is public. */
export function useSaveMyPost() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<MyBlogPost, Error, { readonly id: string | null; readonly fields: MyBlogPostCreate }>({
    mutationFn: async ({ id, fields }) =>
      myBlogPostSchema.parse(
        id === null ? await api.send("POST", POSTS_PATH, { body: fields }) : await api.send("PATCH", `${POSTS_PATH}/${id}`, { body: fields }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: MY_POSTS_KEY }),
  });
}

export function useMyPostAction() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<MyBlogPost, Error, { readonly id: string; readonly action: MyPostAction }>({
    mutationFn: async ({ id, action }) => myBlogPostSchema.parse(await api.send("PATCH", `${POSTS_PATH}/${id}`, { body: { action } })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: MY_POSTS_KEY }),
  });
}

export function useDeleteMyPost() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: async (id) => {
      await api.send("DELETE", `${POSTS_PATH}/${id}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [...MY_POSTS_KEY, "list"] }),
  });
}

/** Uploads a redrawn copy, so no EXIF leaves the browser; the size limit applies to that copy. */
export function useUploadMyImage() {
  const api = useApi();
  return useMutation({
    mutationFn: async (file: File) => {
      const clean = await reencodeImage(file);
      if (clean.size > BLOG_IMAGE_MAX_BYTES) throw new ApiError({ status: HTTP_TOO_LARGE, code: "BLOG_IMAGE_TOO_LARGE" });
      return blogImageResponseSchema.parse(await api.send("POST", "/me/blog/images", { rawBody: clean }));
    },
  });
}

export interface MyPostFields {
  readonly title: string;
  readonly summary: string;
  readonly category: CommunityCategory;
  readonly symbolsText: string;
  readonly bodyMd: string;
  readonly coverImageId: string | null;
}

const EMPTY_FIELDS: MyPostFields = { title: "", summary: "", category: "knowledge", symbolsText: "", bodyMd: "", coverImageId: null };

export function toMyPostBody({ symbolsText, ...fields }: MyPostFields): MyBlogPostCreate {
  const symbols = symbolsText.split(",").map((symbol) => symbol.trim().toUpperCase()).filter((symbol) => symbol !== "");
  return { ...fields, symbols };
}

export function useMyPostFields(post: MyBlogPost | null) {
  const [fields, setFields] = useState<MyPostFields>(() =>
    post === null
      ? EMPTY_FIELDS
      : {
          title: post.title,
          summary: post.summary,
          category: post.category,
          symbolsText: post.symbols.join(", "),
          bodyMd: post.bodyMd,
          coverImageId: post.coverImageId,
        },
  );
  const change = useCallback((patch: Partial<MyPostFields>) => setFields((previous) => ({ ...previous, ...patch })), []);
  const appendToBody = useCallback(
    (markdown: string) => setFields((previous) => ({ ...previous, bodyMd: previous.bodyMd === "" ? markdown : `${previous.bodyMd}\n\n${markdown}` })),
    [],
  );
  return { fields, change, appendToBody };
}
