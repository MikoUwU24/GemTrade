import { Link } from "@tanstack/react-router";
import { useLatestNews } from "../../news/news-api";
import { NewsItemRow } from "../../news/NewsItemRow";

const RELATED_NEWS_COUNT = 5;

/** F-29 "Tin liên quan" on the symbol page; hidden when the symbol has no news (retention 90 days). */
export function RelatedNews({ symbol, now = () => new Date() }: { readonly symbol: string; readonly now?: () => Date }) {
  const news = useLatestNews({ region: "vn", symbol }, RELATED_NEWS_COUNT);
  const items = news.data?.items ?? [];
  if (items.length === 0) return null;
  const current = now();
  return (
    <section aria-labelledby="related-news" className="panel">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <h2 id="related-news" className="font-semibold">
          Tin liên quan {symbol}
        </h2>
        <Link to="/news" search={{ symbol }} className="text-sm font-semibold text-primary hover:underline">
          Tất cả tin {symbol} →
        </Link>
      </div>
      <ul>
        {items.map((item) => (
          <NewsItemRow key={item.id} item={item} now={current} showSummary={false} />
        ))}
      </ul>
    </section>
  );
}
