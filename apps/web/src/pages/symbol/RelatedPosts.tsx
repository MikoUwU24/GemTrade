import { Link } from "@tanstack/react-router";
import { useRelatedPosts } from "../blog/use-blog";
import { formatVnDate } from "../../lib/vn-date";

/** F-30 "Bài viết liên quan" on the symbol page; hidden when no published post is tagged with the symbol. */
export function RelatedPosts({ symbol }: { readonly symbol: string }) {
  const posts = useRelatedPosts(symbol).data ?? [];
  if (posts.length === 0) return null;
  return (
    <section aria-labelledby="related-posts" className="panel">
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
