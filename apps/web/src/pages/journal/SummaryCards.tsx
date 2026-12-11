import type { TradeSummary } from "@gemtrade/contracts";

import { EMPTY_VALUE, formatInteger, formatSessions, formatSignedVnd, formatWinRate } from "./journal-format";

interface SummaryCardsProperties {
  readonly summary: TradeSummary;
}

export function SummaryCards({ summary }: SummaryCardsProperties) {
  const cards = [
    { label: "Số giao dịch", value: formatInteger(summary.tradeCount) },
    { label: "Tỷ lệ thắng", value: formatWinRate(summary.winRate) },
    { label: "Lãi/lỗ TB", value: formatSignedVnd(summary.averagePnl) },
    { label: "Nắm giữ TB", value: formatSessions(summary.averageHoldingSessions) },
    { label: "Tốt nhất", value: summary.best ? `${summary.best.symbol} ${formatSignedVnd(summary.best.pnl)}` : EMPTY_VALUE },
    { label: "Tệ nhất", value: summary.worst ? `${summary.worst.symbol} ${formatSignedVnd(summary.worst.pnl)}` : EMPTY_VALUE },
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {cards.map((card) => (
        <div key={card.label} className="rounded-md border bg-panel p-3">
          <dt className="text-xs text-muted-foreground">{card.label}</dt>
          <dd className="figures mt-1 text-sm font-semibold">{card.value}</dd>
        </div>
      ))}
    </dl>
  );
}
