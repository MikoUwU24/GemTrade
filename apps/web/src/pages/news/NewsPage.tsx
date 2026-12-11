import type { NewsItem, NewsRegion } from "@gemtrade/contracts";
import { useCallback, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { messageForError } from "../../auth/error-messages";
import { useMe } from "../../auth/use-me";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { useNewsFeed, useNewsRegions, type NewsFilter } from "../../news/news-api";
import { NewsItemRow } from "../../news/NewsItemRow";

interface NewsSearch {
  readonly region?: NewsRegion;
  readonly source?: string;
  readonly symbol?: string;
  readonly watchlist?: boolean;
}

export interface NewsPageProperties {
  readonly search: NewsSearch;
  readonly onSearchChange: (next: NewsSearch) => void;
  /** Injected so tests render relative times against a fixed clock. */
  readonly now?: () => Date;
}

const REGION_LABELS: Readonly<Record<NewsRegion, string>> = {
  vn: "Việt Nam",
  us: "Mỹ",
  eu: "Châu Âu",
  jp: "Nhật Bản",
};

function sourcesOf(items: readonly NewsItem[]): readonly { readonly id: string; readonly name: string }[] {
  const byId = new Map(items.map((item) => [item.source.id, item.source.name]));
  return [...byId].map(([id, name]) => ({ id, name }));
}

const MIN_REGIONS_FOR_TABS = 2;

type SearchChange = (next: NewsSearch) => void;

function RegionTabs({ value, onChange }: { readonly value: NewsRegion; readonly onChange: (region: NewsRegion) => void }) {
  const regions = useNewsRegions();
  const available = regions.data ?? [];
  // BR-164: tabs only when more than one region is live.
  if (available.length < MIN_REGIONS_FOR_TABS) return null;
  const options = available.map((region) => ({ value: region, label: REGION_LABELS[region] }));
  return <SegmentedTabs label="Khu vực" options={options} value={value} onChange={onChange} />;
}

function SourceSelect({
  search,
  sources,
  onSearchChange,
}: {
  readonly search: NewsSearch;
  readonly sources: readonly { readonly id: string; readonly name: string }[];
  readonly onSearchChange: SearchChange;
}) {
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) =>
      onSearchChange({ ...search, source: event.target.value === "" ? undefined : event.target.value }),
    [onSearchChange, search],
  );
  return (
    <label className="flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
      Nguồn
      <select value={search.source ?? ""} onChange={handleChange} className="min-w-44 rounded-md border bg-background px-2 py-1.5 text-sm text-foreground">
        <option value="">Tất cả nguồn</option>
        {sources.map((source) => (
          <option key={source.id} value={source.id}>
            {source.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function WatchlistToggle({ search, onSearchChange }: { readonly search: NewsSearch; readonly onSearchChange: SearchChange }) {
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onSearchChange({ ...search, watchlist: event.target.checked ? true : undefined }),
    [onSearchChange, search],
  );
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={search.watchlist === true} onChange={handleChange} className="size-4" />
      Chỉ mã trong watchlist của tôi
    </label>
  );
}

function Filters({
  search,
  sources,
  signedIn,
  onSearchChange,
}: {
  readonly search: NewsSearch;
  readonly sources: readonly { readonly id: string; readonly name: string }[];
  readonly signedIn: boolean;
  readonly onSearchChange: SearchChange;
}) {
  const [symbolText, setSymbolText] = useState(search.symbol ?? "");
  const handleSymbolChange = useCallback((event: ChangeEvent<HTMLInputElement>) => setSymbolText(event.target.value), []);
  const submitSymbol = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const symbol = symbolText.trim().toUpperCase();
      onSearchChange({ ...search, symbol: symbol === "" ? undefined : symbol });
    },
    [onSearchChange, search, symbolText],
  );
  return (
    <form onSubmit={submitSymbol} className="panel flex flex-wrap items-end gap-3 p-3">
      <SourceSelect search={search} sources={sources} onSearchChange={onSearchChange} />
      <label className="flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
        Mã
        <input value={symbolText} onChange={handleSymbolChange} placeholder="Ví dụ FPT" className="w-32 rounded-md border bg-background px-2 py-1.5 text-sm uppercase text-foreground" />
      </label>
      <button type="submit" className="rounded-md border px-3 py-1.5 text-sm font-semibold hover:bg-accent">
        Lọc
      </button>
      {signedIn && <WatchlistToggle search={search} onSearchChange={onSearchChange} />}
    </form>
  );
}

function FeedBody({
  items,
  now,
  isLoading,
  error,
}: {
  readonly items: readonly NewsItem[];
  readonly now: Date;
  readonly isLoading: boolean;
  readonly error: unknown;
}) {
  if (error !== null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {messageForError(error)}
      </p>
    );
  }
  if (isLoading) return null;
  if (items.length === 0) return <p className="panel p-4 text-sm text-muted-foreground">Chưa có tin phù hợp.</p>;
  return (
    <ul aria-label="Danh sách tin" className="panel">
      {items.map((item) => (
        <NewsItemRow key={item.id} item={item} now={now} />
      ))}
    </ul>
  );
}

/** F-29 `/news`: latest headlines with region tabs (BR-164) and source / symbol / watchlist filters. */
export function NewsPage({ search, onSearchChange, now = () => new Date() }: NewsPageProperties) {
  const { me } = useMe();
  const region = search.region ?? "vn";
  const filter: NewsFilter = useMemo(
    () => ({ region, source: search.source, symbol: search.symbol, watchlist: me !== null && search.watchlist === true }),
    [region, search.source, search.symbol, search.watchlist, me],
  );
  const feed = useNewsFeed(filter);
  const handleRegionChange = useCallback((next: NewsRegion) => onSearchChange({ region: next }), [onSearchChange]);
  const handleMore = useCallback(() => void feed.fetchNextPage(), [feed]);
  const items = useMemo(() => feed.data?.pages.flatMap((page) => page.items) ?? [], [feed.data]);
  const current = now();
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Tin tức thị trường</h1>
          <p className="text-sm text-muted-foreground">
            Tiêu đề và tóm tắt do nguồn cung cấp. Bấm để đọc bài gốc ở tab mới. Tin chỉ để tham khảo.
          </p>
        </div>
        <RegionTabs value={region} onChange={handleRegionChange} />
      </header>
      <Filters key={search.symbol ?? ""} search={search} sources={sourcesOf(items)} signedIn={me !== null} onSearchChange={onSearchChange} />
      <FeedBody items={items} now={current} isLoading={feed.isLoading} error={feed.isError ? feed.error : null} />
      {feed.hasNextPage && (
        <button
          type="button"
          onClick={handleMore}
          disabled={feed.isFetchingNextPage}
          className="self-center rounded-md border px-4 py-2 text-sm font-semibold hover:bg-accent disabled:opacity-50"
        >
          Xem thêm tin cũ hơn
        </button>
      )}
    </main>
  );
}
