import type { NewsItem } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { formatNewsTime } from "./news-format";

export interface NewsItemRowProperties {
  readonly item: NewsItem;
  readonly now: Date;
  /** Compact rows (home block, symbol page) hide the summary. */
  readonly showSummary?: boolean;
}

/** One headline: source · time, EN badge for non-Vietnamese items (BR-162), link to the original in a new tab. */
export function NewsItemRow({ item, now, showSummary = true }: NewsItemRowProperties) {
  return (
    <li className="flex flex-col gap-1 border-b px-4 py-3 last:border-b-0">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">{item.source.name}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={item.publishedAt}>{formatNewsTime(item.publishedAt, now)}</time>
        {item.language !== "vi" && (
          <span className="rounded border px-1 text-[10px] font-bold uppercase text-foreground">{item.language}</span>
        )}
      </div>
      <a
        href={item.url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex gap-1.5 font-semibold leading-snug text-foreground hover:underline"
      >
        <span>{item.title}</span>
        <ExternalLink aria-label="Mở bài gốc ở tab mới" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      </a>
      {showSummary && item.summary !== "" && <p className="text-sm text-muted-foreground">{item.summary}</p>}
      {item.symbols.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {item.symbols.map((symbol) => (
            <Link
              key={symbol}
              to="/symbol/$symbol"
              params={{ symbol }}
              className="rounded bg-accent px-1.5 py-0.5 text-xs font-semibold text-primary hover:underline"
            >
              {symbol}
            </Link>
          ))}
        </div>
      )}
    </li>
  );
}
