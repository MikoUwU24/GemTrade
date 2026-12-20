import { BLOG_CATEGORIES, COMMUNITY_CATEGORIES, type BlogCategory } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback } from "react";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { CATEGORY_LABELS } from "./blog-labels";
import { BlogFeed } from "./BlogFeed";

const ALL = "all";
type CategoryTab = BlogCategory | typeof ALL;
type KindTab = "official" | "community";
type SortTab = "new" | "popular";

const KIND_TABS: readonly { readonly value: KindTab; readonly label: string }[] = [
  { value: "official", label: "GemTrade" },
  { value: "community", label: "Cộng đồng" },
];
const SORT_TABS: readonly { readonly value: SortTab; readonly label: string }[] = [
  { value: "new", label: "Mới nhất" },
  { value: "popular", label: "Nổi bật 7 ngày" },
];

function categoryTabs(categories: readonly BlogCategory[]): readonly { readonly value: CategoryTab; readonly label: string }[] {
  return [{ value: ALL, label: "Tất cả" }, ...categories.map((category) => ({ value: category, label: CATEGORY_LABELS[category] }))];
}
const OFFICIAL_TABS = categoryTabs(BLOG_CATEGORIES);
const COMMUNITY_TABS = categoryTabs(COMMUNITY_CATEGORIES);

export interface BlogListSearch {
  readonly tab?: "community" | undefined;
  readonly category?: BlogCategory | undefined;
  readonly sort?: "popular" | undefined;
}

interface ListProperties {
  readonly search: BlogListSearch;
  readonly onSearchChange: (next: BlogListSearch) => void;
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

function useCategoryChange({ search, onSearchChange }: ListProperties) {
  return useCallback(
    (tab: CategoryTab) => onSearchChange({ ...search, category: tab === ALL ? undefined : tab }),
    [onSearchChange, search],
  );
}

function OfficialList({ search, onSearchChange }: ListProperties) {
  const handleCategory = useCategoryChange({ search, onSearchChange });
  return (
    <>
      <SegmentedTabs label="Chuyên mục" options={OFFICIAL_TABS} value={search.category ?? ALL} onChange={handleCategory} />
      {search.category === "knowledge" && <LearnCard />}
      <BlogFeed filter={{ category: search.category }} />
    </>
  );
}

function CommunityList({ search, onSearchChange }: ListProperties) {
  const handleCategory = useCategoryChange({ search, onSearchChange });
  const handleSort = useCallback(
    (sort: SortTab) => onSearchChange({ ...search, sort: sort === "popular" ? sort : undefined }),
    [onSearchChange, search],
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedTabs label="Sắp xếp" options={SORT_TABS} value={search.sort ?? "new"} onChange={handleSort} />
        <Link to="/my-posts" className="ml-auto rounded bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground">
          Viết bài
        </Link>
      </div>
      <SegmentedTabs label="Chuyên mục" options={COMMUNITY_TABS} value={search.category ?? ALL} onChange={handleCategory} />
      <p className="text-sm text-muted-foreground">
        Bài do người dùng viết, không phải khuyến nghị đầu tư và không thể hiện quan điểm của GemTrade.
      </p>
      <BlogFeed filter={{ kind: "community", sort: search.sort, category: search.category }} />
    </>
  );
}

/** F-30 public blog: official posts and the community tab (BR-208). */
export function BlogListPage({ search, onSearchChange }: ListProperties) {
  const handleKind = useCallback((kind: KindTab) => onSearchChange(kind === "community" ? { tab: kind } : {}), [onSearchChange]);
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-3 p-4">
      <h1 className="text-2xl font-semibold">Blog</h1>
      <SegmentedTabs label="Nguồn bài viết" options={KIND_TABS} value={search.tab ?? "official"} onChange={handleKind} />
      {search.tab === "community" ? (
        <CommunityList search={search} onSearchChange={onSearchChange} />
      ) : (
        <OfficialList search={search} onSearchChange={onSearchChange} />
      )}
    </main>
  );
}
