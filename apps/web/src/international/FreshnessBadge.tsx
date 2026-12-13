import { MARKET_TIME_ZONE, type Freshness, type FreshnessClass, type Market } from "@gemtrade/contracts";
import { cn } from "@/lib/utils";

const LOCALE = "vi-VN";

const MARKET_ZONE_LABEL: Readonly<Record<Market, string>> = {
  us: "ET",
  vn: "VN",
};

const BADGE_TONE_CLASS: Readonly<Record<FreshnessClass, string>> = {
  realtime: "bg-up/15 text-up",
  delayed: "bg-warn/15 text-warn",
  lost: "bg-destructive/15 text-destructive",
};

const clockFormatterCache = new Map<Market, Intl.DateTimeFormat>();

function getClockFormatter(market: Market): Intl.DateTimeFormat {
  const cached = clockFormatterCache.get(market);
  if (cached !== undefined) {
    return cached;
  }
  const created = new Intl.DateTimeFormat(LOCALE, {
    timeZone: MARKET_TIME_ZONE[market],
    hour: "2-digit",
    minute: "2-digit",
    // h23 keeps midnight as 00:00 instead of 24:00 in vi-VN.
    hourCycle: "h23",
  });
  clockFormatterCache.set(market, created);
  return created;
}

function formatMarketClock(isoTimestamp: string, market: Market): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return "--:--";
  }
  return getClockFormatter(market).format(parsed);
}

function formatFreshnessLabel(freshness: Freshness, market: Market): string {
  switch (freshness.class) {
    case "realtime":
      return "Realtime";
    case "delayed":
      return `Trễ ~15 phút · giá lúc ${formatMarketClock(freshness.asOf, market)} (${MARKET_ZONE_LABEL[market]})`;
    case "lost":
      return "Mất dữ liệu";
  }
}

interface FreshnessBadgeProperties {
  readonly freshness: Freshness | null | undefined;
  readonly market?: Market;
  readonly className?: string;
}

/** Displays market data freshness in the exchange's local clock; renders nothing if freshness is missing. */
export function FreshnessBadge({ freshness, market = "us", className }: FreshnessBadgeProperties) {
  if (freshness == null) {
    return null;
  }
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-sm px-1.5 py-0.5 text-xs font-medium",
        BADGE_TONE_CLASS[freshness.class],
        className,
      )}
    >
      {formatFreshnessLabel(freshness, market)}
    </span>
  );
}

/** Returns true only when freshness metadata exists and is not lost (BR-174). */
export function canRenderFreshPrice(freshness: Freshness | null | undefined): freshness is Freshness {
  return freshness != null && freshness.class !== "lost";
}

interface FreshPriceProperties {
  readonly price: number | null | undefined;
  readonly freshness: Freshness | null | undefined;
  readonly formatPrice: (price: number) => string;
  readonly className?: string;
}

/** Renders a formatted price only when freshness is present and not lost (BR-174); otherwise renders `—`. */
export function FreshPrice({ price, freshness, formatPrice, className }: FreshPriceProperties) {
  const shouldRender = canRenderFreshPrice(freshness) && price != null;
  return <span className={className}>{shouldRender ? formatPrice(price) : "—"}</span>;
}
