import { INTERNATIONAL_MARKETS, type InternationalMarket, type MarketOverviewResponse } from "@gemtrade/contracts";
import { SourceAttribution } from "../../international/SourceAttribution";
import { formatDayMonth } from "../../lib/vn-time";
import { MarketSelector } from "../../market/MarketSelector";
import { NewsDigest } from "../../news/NewsDigest";
import { DegradedBanner } from "../../trading/international/DegradedBanner";
import { BasketBoard } from "./BasketBoard";
import { BreadthSummary } from "./BreadthSummary";
import { IndexPanel } from "./IndexPanel";
import { InternationalMovers } from "./InternationalMovers";
import { SectorHeatmap } from "./SectorHeatmap";
import { useMarketOverview } from "./use-market-page";

function sessionCaption({ inSession, sessionDate }: Pick<MarketOverviewResponse, "inSession" | "sessionDate">): string {
  if (inSession) return "Trong phiên";
  return sessionDate === null ? "Chưa có dữ liệu giá" : `Chốt phiên ${formatDayMonth(sessionDate)}`;
}

function OverviewBlocks({ market, overview }: { readonly market: InternationalMarket; readonly overview: MarketOverviewResponse }) {
  return (
    <>
      <DegradedBanner marketStatus={overview.degraded ? "degraded" : undefined} market={market} />
      {overview.index && <IndexPanel market={market} index={overview.index} />}
      <BreadthSummary breadth={overview.breadth} />
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_400px]">
        <SectorHeatmap market={market} sectors={overview.heatmap} />
        <InternationalMovers market={market} movers={overview.movers} />
      </div>
    </>
  );
}

/** F-22, F-31: overview of one international market. */
export function InternationalMarketPage({ market }: { readonly market: InternationalMarket }) {
  const { displayName, newsRegion } = INTERNATIONAL_MARKETS[market];
  const { data: overview, error } = useMarketOverview(market);
  return (
    <main className="flex flex-col gap-3 p-3">
      <MarketSelector current={market} />
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h1 className="text-xl font-semibold">{displayName}</h1>
        {overview && <p className="text-sm text-muted-foreground">{sessionCaption(overview)}</p>}
      </div>
      <SourceAttribution markets={[market]} />
      {error && !overview && (
        <p role="alert" className="text-sm text-destructive">Không tải được dữ liệu thị trường, vui lòng thử lại sau.</p>
      )}
      {overview && <OverviewBlocks market={market} overview={overview} />}
      <BasketBoard market={market} inSession={overview?.inSession ?? false} />
      <NewsDigest region={newsRegion} />
    </main>
  );
}
