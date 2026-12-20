import { useCallback } from "react";
import { messageForError } from "../../auth/error-messages";
import { BlogPostCard } from "./BlogPostCard";
import { useBlogFeed, type BlogListFilter } from "./use-blog";

/** Paged list of published posts for one filter. */
export function BlogFeed({ filter }: { readonly filter: BlogListFilter }) {
  const feed = useBlogFeed(filter);
  const handleMore = useCallback(() => void feed.fetchNextPage(), [feed]);
  const posts = feed.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      {feed.error && <p role="alert" className="text-sm text-destructive">{messageForError(feed.error)}</p>}
      {feed.isSuccess && posts.length === 0 && <p className="text-sm text-muted-foreground">Chưa có bài viết.</p>}
      {posts.length > 0 && (
        <ul aria-label="Danh sách bài viết" className="panel divide-y">
          {posts.map((post) => <BlogPostCard key={post.id} post={post} />)}
        </ul>
      )}
      {feed.hasNextPage && (
        <button type="button" onClick={handleMore} disabled={feed.isFetchingNextPage} className="self-center text-sm font-semibold text-primary">
          Xem thêm
        </button>
      )}
    </>
  );
}
