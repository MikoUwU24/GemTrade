import type { BlogPostPublic } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { messageForError } from "../../auth/error-messages";
import { formatVnDate } from "../../lib/vn-date";
import { CATEGORY_LABELS } from "./blog-labels";
import { CommentSection } from "./CommentSection";
import { PostActions } from "./PostActions";
import { useBlogPost } from "./use-blog";

function AuthorName({ author }: { readonly author: NonNullable<BlogPostPublic["author"]> }) {
  if (author.publicId === undefined) return <span>· {author.displayName}</span>;
  return (
    <span>
      · <Link to="/authors/$publicId" params={{ publicId: author.publicId }} className="text-primary hover:underline">{author.displayName}</Link>
    </span>
  );
}

function PostMeta({ post }: { readonly post: BlogPostPublic }) {
  return (
    <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
      {post.kind === "community" && <span className="rounded bg-accent px-1.5 text-xs font-semibold text-foreground">Cộng đồng</span>}
      <span>{CATEGORY_LABELS[post.category]}</span>
      {post.author && <AuthorName author={post.author} />}
      <span>·</span>
      <time dateTime={post.publishedAt}>{formatVnDate(post.publishedAt)}</time>
      {post.contentUpdatedAt && <span>{`Cập nhật ${formatVnDate(post.contentUpdatedAt)}`}</span>}
    </p>
  );
}

function PostArticle({ post }: { readonly post: BlogPostPublic }) {
  return (
    <article className="flex flex-col gap-3">
      {post.cover && <img src={post.cover.url} alt="" className="max-h-80 w-full rounded object-cover" />}
      <h1 className="text-2xl font-semibold">{post.title}</h1>
      <PostMeta post={post} />
      {post.disclaimer && (
        <p role="note" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {post.disclaimer}
        </p>
      )}
      {/* R9: `html` is rendered and sanitized by the API (sanitize-html allow-list); the client never renders Markdown itself. */}
      <div className="blog-body" dangerouslySetInnerHTML={{ __html: post.html }} />
      {post.symbols.length > 0 && (
        <p className="flex flex-wrap gap-1.5">
          {post.symbols.map((symbol) => (
            <Link key={symbol} to="/symbol/$symbol" params={{ symbol }} className="rounded bg-accent px-1.5 py-0.5 text-xs font-semibold">
              {symbol}
            </Link>
          ))}
        </p>
      )}
    </article>
  );
}

/** F-30 post page: date, update date (BR-156), disclaimer above the body (BR-158), symbol chips. */
export function BlogPostPage({ slug }: { readonly slug: string }) {
  const post = useBlogPost(slug);
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-3 p-4">
      <Link to="/blog" search={post.data?.kind === "community" ? { tab: "community" } : {}} className="text-sm text-primary hover:underline">← Blog</Link>
      {post.error && <p role="alert" className="text-sm text-destructive">{messageForError(post.error)}</p>}
      {post.data && <PostArticle post={post.data} />}
      {post.data?.kind === "community" && (
        <>
          <PostActions post={post.data} />
          <CommentSection slug={slug} />
        </>
      )}
    </main>
  );
}
