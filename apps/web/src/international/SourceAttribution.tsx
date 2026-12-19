import { INTERNATIONAL_MARKETS, type InternationalMarket } from "@gemtrade/contracts";
import { cn } from "@/lib/utils";

interface SourceAttributionProperties {
  /** Markets on screen; each distinct data source is credited once. */
  readonly markets?: readonly InternationalMarket[];
  readonly className?: string;
}

const US_ONLY: readonly InternationalMarket[] = ["us"];

export function SourceAttribution({ markets = US_ONLY, className }: SourceAttributionProperties) {
  const labels = [...new Set(markets.map((market) => INTERNATIONAL_MARKETS[market].sourceLabel))];
  return (
    <>
      {labels.map((label) => (
        <p key={label} className={cn("text-xs text-muted-foreground", className)}>
          {label}
        </p>
      ))}
    </>
  );
}
