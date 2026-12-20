import type { BlogPostSummary } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { formatVnDate } from "../../lib/vn-date";
import { CATEGORY_LABELS } from "./blog-labels";

export function BlogPostCard({ post }: { readonly post: BlogPostSummary }) {
  return (
    <li className="flex gap-3 px-4 py-3">
      {post.cover && <img src={post.cover.url} alt="" className="h-16 w-24 shrink-0 rounded object-cover" loading="lazy" />}
      <div className="flex min-w-0 flex-col gap-1">
        <Link to="/blog/$slug" params={{ slug: post.slug }} className="font-semibold hover:underline">
          {post.title}
        </Link>
        {post.summary && <p className="line-clamp-2 text-sm text-muted-foreground">{post.summary}</p>}
        <p className="text-xs text-muted-foreground">
          {CATEGORY_LABELS[post.category]} · {formatVnDate(post.publishedAt)}
          {post.kind === "community" && ` · ${post.author?.displayName ?? ""} · ${String(post.likeCount)} thích · ${String(post.commentCount)} bình luận`}
        </p>
      </div>
    </li>
  );
}
