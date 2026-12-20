import type { NewsItem, NewsRegion } from "@gemtrade/contracts";
import type { ReactNode } from "react";
import { useLatestNews } from "./news-api";
import { NewsItemRow } from "./NewsItemRow";

const DIGEST_COUNT = 10;
const currentTime = () => new Date();

interface DigestSectionProperties {
  readonly items: readonly NewsItem[];
  readonly now: () => Date;
  readonly caption?: string | undefined;
  readonly children?: ReactNode;
}

function DigestSection({ items, now, caption, children }: DigestSectionProperties) {
  const current = now();
  return (
    <section aria-label="Điểm tin" className="panel">
      <div className="flex items-baseline gap-2 border-b px-4 py-2">
        <h2 className="font-semibold">Điểm tin</h2>
        {caption !== undefined && items.length > 0 && <span className="text-xs text-muted-foreground">{caption}</span>}
      </div>
      {children}
      <ul>
        {items.map((item) => (
          <NewsItemRow key={item.id} item={item} now={current} showSummary={false} />
        ))}
      </ul>
    </section>
  );
}

interface RegionDigestProperties {
  readonly region: NewsRegion;
  readonly now: () => Date;
  readonly caption?: string;
}

/** Latest headlines of a region (BR-163). */
function RegionDigest({ region, now, caption }: RegionDigestProperties) {
  const { data, error } = useLatestNews({ region }, DIGEST_COUNT);
  return (
    <DigestSection items={data?.items ?? []} now={now} caption={caption}>
      {error && <p className="p-4 text-sm text-muted-foreground">Không tải được tin, vui lòng thử lại sau.</p>}
      {data?.items.length === 0 && <p className="p-4 text-sm text-muted-foreground">Chưa có nguồn tin cho khu vực này</p>}
    </DigestSection>
  );
}

function SymbolDigest({ region, symbol, now }: RegionDigestProperties & { readonly symbol: string }) {
  const { data, isPending } = useLatestNews({ region, symbol }, DIGEST_COUNT);
  if (isPending) return null;
  const items = data?.items ?? [];
  return items.length === 0 ? <RegionDigest region={region} caption="Tin khu vực" now={now} /> : <DigestSection items={items} now={now} />;
}

interface NewsDigestProperties {
  readonly region: NewsRegion;
  readonly symbol?: string;
  readonly now?: () => Date;
}

/** News at the bottom of a market or symbol page; a symbol without news shows its region's. */
export function NewsDigest({ region, symbol, now = currentTime }: NewsDigestProperties) {
  return symbol === undefined ? <RegionDigest region={region} now={now} /> : <SymbolDigest region={region} symbol={symbol} now={now} />;
}
