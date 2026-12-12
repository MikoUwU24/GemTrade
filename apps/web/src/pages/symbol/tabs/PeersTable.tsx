import type { PeersResponse } from "@gemtrade/contracts";
import { formatPercent, formatRatio } from "../../../fundamentals/format";

const MEDIAN_HINT = "Cần ≥ 5 mã có dữ liệu";
type Metrics = PeersResponse["median"];

function MetricCells({ metrics, hint }: { readonly metrics: Metrics; readonly hint?: string }) {
  const cell = (text: string, value: number | null) => (
    <td className="px-2 py-1" title={value === null ? hint : undefined}>{text}</td>
  );
  return (
    <>
      {cell(formatRatio(metrics.pe), metrics.pe)}
      {cell(formatRatio(metrics.pb), metrics.pb)}
      {cell(formatPercent(metrics.roe), metrics.roe)}
      {cell(formatPercent(metrics.revenueGrowthYoy), metrics.revenueGrowthYoy)}
      {cell(formatPercent(metrics.profitGrowthYoy), metrics.profitGrowthYoy)}
    </>
  );
}

/** BR-131 peers of the same industry; the symbol's own row is highlighted; a median needs ≥ 5 values. */
export function PeersTable({ peers }: { readonly peers: PeersResponse }) {
  if (peers.reason === "no_industry") return <p className="p-3 text-sm text-muted-foreground">Chưa có thông tin ngành để so sánh.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="px-2 py-1 text-left">Mã</th><th className="px-2 py-1">P/E</th><th className="px-2 py-1">P/B</th><th className="px-2 py-1">ROE</th>
            <th className="px-2 py-1">Tăng trưởng DT</th><th className="px-2 py-1">Tăng trưởng LN</th><th className="px-2 py-1">Kỳ</th>
          </tr>
        </thead>
        <tbody className="figures">
          {peers.peers.map((peer) => (
            <tr key={peer.symbol} aria-current={peer.self ? "true" : undefined} className={`border-t ${peer.self ? "bg-accent font-semibold" : ""}`}>
              <th scope="row" className="ticker px-2 py-1 text-left font-normal">{peer.symbol}</th>
              <MetricCells metrics={peer} />
              <td className="px-2 py-1 text-xs">{peer.period}</td>
            </tr>
          ))}
          <tr className="border-t-2">
            <th scope="row" className="px-2 py-1 text-left">Trung vị ngành</th>
            <MetricCells metrics={peers.median} hint={MEDIAN_HINT} />
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}
