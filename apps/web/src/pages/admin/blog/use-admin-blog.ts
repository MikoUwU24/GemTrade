import {
  BLOG_IMAGE_MAX_BYTES,
  blogAdminListResponseSchema,
  blogImageResponseSchema,
  blogPostAdminSchema,
  blogPreviewResponseSchema,
  type BlogCategory,
  type BlogPostAdmin,
  type BlogPostCreate,
  type BlogPostUpdate,
  type BlogState,
} from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../../api/client";
import { useApi } from "../../../api/context";

const ADMIN_BLOG_KEY = ["admin", "blog"] as const;
const POSTS_PATH = "/admin/blog/posts";

export function useAdminPosts(state: BlogState | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: [...ADMIN_BLOG_KEY, "list", state ?? "all"],
    queryFn: async () =>
      blogAdminListResponseSchema.parse(await api.send("GET", state === undefined ? POSTS_PATH : `${POSTS_PATH}?state=${state}`)),
  });
}

export function useAdminPost(id: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: [...ADMIN_BLOG_KEY, "post", id],
    queryFn: async () => blogPostAdminSchema.parse(await api.send("GET", `${POSTS_PATH}/${id ?? ""}`)),
    enabled: id !== null,
  });
}

export function useBlogPreview(input: { readonly bodyMd: string; readonly category: BlogCategory }) {
  const api = useApi();
  return useQuery({
    queryKey: [...ADMIN_BLOG_KEY, "preview", input.category, input.bodyMd],
    queryFn: async () => blogPreviewResponseSchema.parse(await api.send("POST", "/admin/blog/preview", { body: input })).html,
    enabled: input.bodyMd.trim().length > 0,
  });
}

export interface SavePostInput {
  readonly id: string | null;
  readonly fields: BlogPostCreate;
  readonly action: NonNullable<BlogPostUpdate["action"]>;
  readonly publishAt?: string;
}

/** A new post is created as a draft first; any other action is a PATCH on its id. */
export function useSavePost() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<BlogPostAdmin, Error, SavePostInput>({
    mutationFn: async ({ id, fields, action, publishAt }) => {
      const postId = id ?? (action === "save" ? null : blogPostAdminSchema.parse(await api.send("POST", POSTS_PATH, { body: fields })).id);
      if (postId === null) return blogPostAdminSchema.parse(await api.send("POST", POSTS_PATH, { body: fields }));
      const body = { ...fields, action, ...(publishAt === undefined ? {} : { publishAt }) };
      return blogPostAdminSchema.parse(await api.send("PATCH", `${POSTS_PATH}/${postId}`, { body }));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ADMIN_BLOG_KEY }),
  });
}

export function useDeleteDraft() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: async (id) => {
      await api.send("DELETE", `${POSTS_PATH}/${id}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ADMIN_BLOG_KEY }),
  });
}

const HTTP_TOO_LARGE = 413;

/**
 * BR-157: the API refuses images over 2 MiB, but it answers before the upload finishes and proxies
 * may then drop the connection instead of relaying the 413, so an oversized file is stopped here first.
 */
export function useUploadImage() {
  const api = useApi();
  return useMutation({
    mutationFn: async (file: File) => {
      if (file.size > BLOG_IMAGE_MAX_BYTES) throw new ApiError({ status: HTTP_TOO_LARGE, code: "BLOG_IMAGE_TOO_LARGE" });
      return blogImageResponseSchema.parse(await api.send("POST", "/admin/blog/images", { rawBody: file }));
    },
  });
}
