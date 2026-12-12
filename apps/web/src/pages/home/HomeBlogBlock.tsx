import { Link } from "@tanstack/react-router";
import { formatVnDate } from "../../lib/vn-date";
import { CATEGORY_LABELS } from "../blog/blog-labels";
import { useLatestPosts } from "../blog/use-blog";

/** F-22 §17.3 + F-30: the newest blog posts on the home page; hidden while there is none (BR-119). */
export function HomeBlogBlock() {
  const posts = useLatestPosts().data ?? [];
  if (posts.length === 0) return null;
  return (
    <section aria-labelledby="home-blog" className="panel min-w-0">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <h2 id="home-blog" className="font-semibold">
          Bài viết mới
        </h2>
        <Link to="/blog" className="text-sm font-semibold text-primary hover:underline">
          Xem blog →
        </Link>
      </div>
      <ul className="divide-y">
        {posts.map((post) => (
          <li key={post.id} className="px-4 py-2 text-sm">
            <Link to="/blog/$slug" params={{ slug: post.slug }} className="font-medium hover:underline">
              {post.title}
            </Link>
            <p className="text-xs text-muted-foreground">
              {CATEGORY_LABELS[post.category]} · {formatVnDate(post.publishedAt)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
