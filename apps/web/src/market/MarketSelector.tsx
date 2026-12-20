import { MARKET_REGIONS, MARKET_TAB_LABEL, marketPagePath, type Market, type MarketRegionInfo } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";

export const BOARD_SECTION_ID = "bang-gia";

/** `board` keeps the user on price tables: the VN board or the board block of a market page. */
type SelectorTarget = "overview" | "board";

interface MarketLinkProperties {
  readonly market: Market;
  readonly label: string;
  readonly isCurrent: boolean;
  readonly target: SelectorTarget;
}

const EXACT = { exact: true } as const;
const LINK_CLASS = "shrink-0 border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors";
const CURRENT_CLASS = "border-primary font-semibold text-foreground";
const OTHER_CLASS = "border-transparent text-muted-foreground hover:text-foreground";

function MarketLink({ market, label, isCurrent, target }: MarketLinkProperties) {
  const isBoard = target === "board";
  return (
    <Link
      to={isBoard && market === "vn" ? "/board" : marketPagePath(market)}
      hash={isBoard && market !== "vn" ? BOARD_SECTION_ID : undefined}
      activeOptions={EXACT}
      aria-current={isCurrent ? "page" : undefined}
      className={`${LINK_CLASS} ${isCurrent ? CURRENT_CLASS : OTHER_CLASS}`}
    >
      {label}
    </Link>
  );
}

function firstMarketOf(region: MarketRegionInfo): Market {
  return region.markets[0] ?? "vn";
}

interface MarketSelectorProperties {
  readonly current: Market;
  readonly target?: SelectorTarget;
}

/** BR-200: region first, then the exchange when a region has several. */
export function MarketSelector({ current, target = "overview" }: MarketSelectorProperties) {
  const currentRegion = MARKET_REGIONS.find((region) => region.markets.includes(current));
  const exchanges = currentRegion?.markets ?? [];
  return (
    <div className="panel flex flex-wrap items-center">
      <nav aria-label="Chọn thị trường" className="flex overflow-x-auto [scrollbar-width:none]">
        {MARKET_REGIONS.map((region) => (
          <MarketLink
            key={region.region}
            market={firstMarketOf(region)}
            label={region.label}
            isCurrent={region === currentRegion}
            target={target}
          />
        ))}
      </nav>
      {exchanges.length > 1 && (
        <nav aria-label="Chọn sàn" className="flex overflow-x-auto border-l [scrollbar-width:none]">
          {exchanges.map((market) => (
            <MarketLink key={market} market={market} label={MARKET_TAB_LABEL[market]} isCurrent={market === current} target={target} />
          ))}
        </nav>
      )}
    </div>
  );
}
