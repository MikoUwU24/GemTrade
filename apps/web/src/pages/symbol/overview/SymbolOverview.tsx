import { isInternationalMarket, PERIOD_KEYS, type SymbolOverviewResponse } from "@gemtrade/contracts";
import { formatDayMonth } from "../../../lib/vn-time";
import { PerformanceStrip } from "../../../market/PerformanceStrip";
import { CorporateActionsTable } from "./CorporateActionsTable";
import { KeyStats, VnKeyStats } from "./KeyStats";
import { SectorPeersTable } from "./SectorPeersTable";
import { TradingInfoCard } from "./TradingInfoCard";

function sessionCaption({ inSession, sessionDate }: SymbolOverviewResponse): string {
  if (inSession) return "Trong phiên";
  return sessionDate === null ? "Chưa có dữ liệu giá" : `Chốt phiên ${formatDayMonth(sessionDate)}`;
}

/** H7 blocks between the chart and the tabs. VN symbols keep dividends and peers in their own tabs. */
export function SymbolOverview({ overview }: { readonly overview: SymbolOverviewResponse }) {
  const { market, symbol, currency, returns, corporateActions, peers } = overview;
  return (
    <>
      <section aria-label="Hiệu suất giá" className="panel flex flex-col gap-2 p-3">
        <div className="flex items-baseline gap-3">
          <h2 className="text-sm font-semibold">Hiệu suất</h2>
          <span className="text-xs text-muted-foreground">{sessionCaption(overview)}</span>
        </div>
        <PerformanceStrip returns={returns} periods={PERIOD_KEYS} />
      </section>
      {isInternationalMarket(market) ? <KeyStats overview={overview} /> : <VnKeyStats symbol={symbol} overview={overview} />}
      <TradingInfoCard overview={overview} />
      {isInternationalMarket(market) && (
        <div className="grid items-start gap-3 lg:grid-cols-2">
          <CorporateActionsTable currency={currency} corporateActions={corporateActions} />
          <SectorPeersTable market={market} peers={peers} />
        </div>
      )}
    </>
  );
}
