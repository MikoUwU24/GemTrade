import {
  MARKET_TIME_ZONE,
  type Freshness,
  type FreshnessClass,
  type Market,
} from "@gemtrade/contracts";
import { cn } from "@/lib/utils";
import { marketZoneLabel } from "./market-display";

const LOCALE = "vi-VN";
const MS_PER_MINUTE = 60_000;
// Past an hour (closed market, weekend) a minute count stops helping; the clock time says enough.
const MAX_DELAY_MINUTES_SHOWN = 60;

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

/** BR-174: the measured age of the price, not the nominal feed delay. */
function formatDelay(isoTimestamp: string, now: Date): string {
  const ageMs = now.getTime() - Date.parse(isoTimestamp);
  if (Number.isNaN(ageMs)) return "Trễ";
  const minutes = Math.max(1, Math.round(ageMs / MS_PER_MINUTE));
  return minutes >= MAX_DELAY_MINUTES_SHOWN ? "Trễ" : `Trễ ~${String(minutes)} phút`;
}

function formatFreshnessLabel(freshness: Freshness, input: { readonly market: Market; readonly now: Date }): string {
  const { market } = input;
  switch (freshness.class) {
    case "realtime":
      return "Realtime";
    case "delayed":
      return `${formatDelay(freshness.asOf, input.now)} · giá lúc ${formatMarketClock(freshness.asOf, market)} (${marketZoneLabel(market)})`;
    case "lost":
      return "Mất dữ liệu";
  }
}

interface FreshnessBadgeProperties {
  readonly freshness: Freshness | null | undefined;
  readonly market?: Market;
  readonly className?: string;
  /** Clock used to age a delayed price; tests pin it, the app uses the render time. */
  readonly now?: Date;
}

/** Displays market data freshness in the exchange's local clock; renders nothing if freshness is missing. */
export function FreshnessBadge({ freshness, market = "us", className, now }: FreshnessBadgeProperties) {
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
      {formatFreshnessLabel(freshness, { market, now: now ?? new Date() })}
    </span>
  );
}

const FRESHNESS_TAG_LABEL: Readonly<Record<FreshnessClass, string>> = {
  realtime: "Realtime",
  delayed: "Trễ",
  lost: "Mất dữ liệu",
};

/** Short badge for table rows, where the age of each price would not fit. */
export function FreshnessTag({ freshness }: { readonly freshness: FreshnessClass }) {
  return (
    <span className={cn("rounded-sm px-1.5 py-0.5 text-xs font-medium", BADGE_TONE_CLASS[freshness])}>
      {FRESHNESS_TAG_LABEL[freshness]}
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
