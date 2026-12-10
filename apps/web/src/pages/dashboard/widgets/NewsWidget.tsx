import { NEWS_REGIONS, newsRegionSchema, type NewsRegion } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useState, type ChangeEvent } from "react";
import { useLatestNews } from "../../../news/news-api";
import { formatNewsTime } from "../../../news/news-format";

const MAX_ITEMS = 6;
/** Per-browser choice; dashboard layouts carry no per-widget settings. */
const REGION_STORAGE_KEY = "gemtrade:news-widget-region";
const REGION_LABELS: Readonly<Record<NewsRegion, string>> = { vn: "Việt Nam", us: "Mỹ", eu: "Châu Âu", jp: "Nhật Bản" };

function storedRegion(): NewsRegion {
  try {
    const parsed = newsRegionSchema.safeParse(localStorage.getItem(REGION_STORAGE_KEY));
    return parsed.success ? parsed.data : "vn";
  } catch (error) {
    console.warn("news widget region is unreadable, using vn", error);
    return "vn";
  }
}

function storeRegion(region: NewsRegion): void {
  try {
    localStorage.setItem(REGION_STORAGE_KEY, region);
  } catch (error) {
    console.warn("news widget region could not be saved", error);
  }
}

/** F-29 dashboard widget with its own region setting (§17.10, BR-163). */
export function NewsWidget({ now = () => new Date() }: { readonly now?: () => Date }) {
  const [region, setRegion] = useState<NewsRegion>(storedRegion);
  const news = useLatestNews({ region }, MAX_ITEMS);
  const changeRegion = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    const next = newsRegionSchema.parse(event.target.value);
    setRegion(next);
    storeRegion(next);
  }, []);
  const current = now();
  return (
    <div className="flex h-full flex-col gap-2 text-xs">
      <label className="flex items-center gap-2 text-muted-foreground">
        Khu vực
        <select
          value={region}
          onChange={changeRegion}
          className="rounded border bg-background px-1.5 py-0.5 text-foreground"
        >
          {NEWS_REGIONS.map((value) => (
            <option key={value} value={value}>
              {REGION_LABELS[value]}
            </option>
          ))}
        </select>
      </label>
      {news.isError && <p role="alert" className="text-destructive">Không tải được tin tức.</p>}
      {news.data?.items.length === 0 && <p className="text-muted-foreground">Chưa có tin cho khu vực này.</p>}
      <ul className="flex flex-col divide-y">
        {(news.data?.items ?? []).map((item) => (
          <li key={item.id} className="py-1.5">
            <a href={item.url} target="_blank" rel="noopener noreferrer" className="block font-medium hover:text-primary">
              {item.title}
            </a>
            <p className="text-[11px] text-muted-foreground">
              {item.source.name} · {formatNewsTime(item.publishedAt, current)}
            </p>
          </li>
        ))}
      </ul>
      <div className="mt-auto border-t pt-2 text-right">
        <Link to="/news" search={{ region }} className="text-primary hover:underline">
          Xem tất cả tin →
        </Link>
      </div>
    </div>
  );
}
