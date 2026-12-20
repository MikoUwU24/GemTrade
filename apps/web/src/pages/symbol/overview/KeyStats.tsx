import type { SymbolOverviewResponse } from "@gemtrade/contracts";
import { useMemo } from "react";
import { formatIsoDate, formatRatio } from "../../../fundamentals/format";
import { usePeers } from "../../../fundamentals/fundamentals-api";
import { formatCompactMoney } from "../../../international/market-row";
import { formatNumber } from "../../../lib/format-number";
import { FactList, type Fact } from "./FactList";
import { createOverviewPriceFormatter, MISSING } from "./overview-format";

type Overview = Pick<SymbolOverviewResponse, "symbol" | "market" | "currency" | "priceScale" | "stats">;

const TWO_DECIMALS = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const numberOrMissing = (value: number | null): string => (value === null ? MISSING : formatNumber(value));

function splitText(split: Overview["stats"]["lastSplit"]): string {
  return split === null ? MISSING : `${String(split.numerator)}:${String(split.denominator)} (${formatIsoDate(split.exDate)})`;
}

function statFacts(overview: Overview): Fact[] {
  const { currency, stats } = overview;
  const price = createOverviewPriceFormatter(overview);
  const range = (low: number | null, high: number | null) => (low === null || high === null ? MISSING : `${price(low)} – ${price(high)}`);
  return [
    ["Biên độ 52 tuần", range(stats.low52w, stats.high52w)],
    ["Biên độ ngày", range(stats.dayLow, stats.dayHigh)],
    ["Mở cửa", price(stats.open)],
    ["Đóng cửa phiên trước", price(stats.previousClose)],
    ["Khối lượng", numberOrMissing(stats.volume)],
    ["KL trung bình 20 phiên", numberOrMissing(stats.avgVolume20)],
    ["GTGD trung bình 20 phiên", formatCompactMoney(stats.avgTradedValue20Minor, currency)],
    ["Tỷ suất cổ tức 12 tháng", stats.dividendYieldTtmPct === null ? MISSING : `${TWO_DECIMALS.format(stats.dividendYieldTtmPct)}%`],
    ["Chia tách gần nhất", splitText(stats.lastSplit)],
    ["Beta 1 năm", stats.beta1y === null ? MISSING : TWO_DECIMALS.format(stats.beta1y)],
  ];
}

function StatsPanel({ facts }: { readonly facts: readonly Fact[] }) {
  return (
    <section aria-label="Chỉ số chính" className="panel">
      <h2 className="border-b px-3 py-2 text-sm font-semibold">Chỉ số chính</h2>
      <FactList facts={facts} />
    </section>
  );
}

/** Only figures computed from stored prices and corporate actions, else "—" (BR-204). */
export function KeyStats({ overview }: { readonly overview: Overview }) {
  const facts = useMemo(() => statFacts(overview), [overview]);
  return <StatsPanel facts={facts} />;
}

/** VN symbols add the valuation ratios of their latest report when there is one. */
export function VnKeyStats({ symbol, overview }: { readonly symbol: string; readonly overview: Overview }) {
  const own = usePeers(symbol).data?.peers.find((peer) => peer.self);
  const facts = useMemo<Fact[]>(
    () => (own === undefined ? statFacts(overview) : [...statFacts(overview), ["P/E", formatRatio(own.pe)], ["P/B", formatRatio(own.pb)]]),
    [overview, own],
  );
  return <StatsPanel facts={facts} />;
}
