import { Link } from "@tanstack/react-router";
import { useLatestNews } from "../../news/news-api";
import { NewsItemRow } from "../../news/NewsItemRow";

const HOME_NEWS_COUNT = 6;

/** F-22 + F-29: latest `vn` news on the home page; hidden when there is none (BR-119). */
export function HomeNewsBlock({ now = () => new Date() }: { readonly now?: () => Date }) {
  const news = useLatestNews({ region: "vn" }, HOME_NEWS_COUNT);
  const items = news.data?.items ?? [];
  if (items.length === 0) return null;
  const current = now();
  return (
    <section aria-labelledby="home-news" className="panel min-w-0">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <h2 id="home-news" className="font-semibold">
          Tin mới
        </h2>
        <Link to="/news" className="text-sm font-semibold text-primary hover:underline">
          Xem tất cả tin →
        </Link>
      </div>
      <ul className="grid md:grid-cols-2">
        {items.map((item) => (
          <NewsItemRow key={item.id} item={item} now={current} showSummary={false} />
        ))}
      </ul>
    </section>
  );
}
