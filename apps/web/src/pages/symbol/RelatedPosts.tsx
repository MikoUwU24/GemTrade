import { Link } from "@tanstack/react-router";
import { useRelatedPosts } from "../blog/use-blog";
import { formatVnDate } from "../../lib/vn-date";

/** F-30 "Bài viết liên quan" tab on the symbol page: up to 5 published posts tagged with the symbol. */
export function RelatedPosts({ symbol }: { readonly symbol: string }) {
  const related = useRelatedPosts(symbol);
  const posts = related.data ?? [];
  if (related.isSuccess && posts.length === 0) {
    return <p className="p-3 text-sm text-muted-foreground">Chưa có bài viết nào nhắc đến {symbol}.</p>;
  }
  return (
    <section aria-labelledby="related-posts">
      <h2 id="related-posts" className="border-b px-4 py-2 font-semibold">
        Bài viết liên quan {symbol}
      </h2>
      <ul className="divide-y">
        {posts.map((post) => (
          <li key={post.id} className="flex items-baseline justify-between gap-3 px-4 py-2 text-sm">
            <Link to="/blog/$slug" params={{ slug: post.slug }} className="hover:underline">
              {post.title}
            </Link>
            <span className="shrink-0 text-xs text-muted-foreground">{formatVnDate(post.publishedAt)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
