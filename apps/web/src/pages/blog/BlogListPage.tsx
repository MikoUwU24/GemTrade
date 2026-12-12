import { BLOG_CATEGORIES, type BlogCategory } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback } from "react";
import { messageForError } from "../../auth/error-messages";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { CATEGORY_LABELS } from "./blog-labels";
import { BlogPostCard } from "./BlogPostCard";
import { useBlogFeed } from "./use-blog";

const ALL = "all";
type CategoryTab = BlogCategory | typeof ALL;
const TABS: readonly { readonly value: CategoryTab; readonly label: string }[] = [
  { value: ALL, label: "Tất cả" },
  ...BLOG_CATEGORIES.map((category) => ({ value: category, label: CATEGORY_LABELS[category] })),
];

export interface BlogListSearch {
  readonly category?: BlogCategory;
}

/** R8: the knowledge tab links the trading-rules explainer that lives at /learn. */
function LearnCard() {
  return (
    <Link to="/learn" className="panel block px-4 py-3 hover:bg-accent">
      <span className="font-semibold">Giải thích luật giao dịch</span>
      <span className="block text-sm text-muted-foreground">T+2, biên độ giá, bước giá, phiên ATO/ATC, ký quỹ phái sinh</span>
    </Link>
  );
}

/** F-30 public blog list with category tabs. */
export function BlogListPage({ search, onSearchChange }: { readonly search: BlogListSearch; readonly onSearchChange: (next: BlogListSearch) => void }) {
  const feed = useBlogFeed(search.category);
  const handleTab = useCallback(
    (tab: CategoryTab) => onSearchChange(tab === ALL ? {} : { category: tab }),
    [onSearchChange],
  );
  const handleMore = useCallback(() => void feed.fetchNextPage(), [feed]);
  const posts = feed.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-3 p-4">
      <h1 className="text-2xl font-semibold">Blog</h1>
      <SegmentedTabs label="Chuyên mục" options={TABS} value={search.category ?? ALL} onChange={handleTab} />
      {search.category === "knowledge" && <LearnCard />}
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
    </main>
  );
}
