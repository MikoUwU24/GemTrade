import type { PerformanceSeason } from "@gemtrade/contracts";
import { formatMoney } from "../../../format/money";

const NULL_DISPLAY = "—";

/** NAV, daily P&L and the cash/stock split of a season account, in the season currency (BR-199). */
export function SeasonPerformanceSummary({ season }: { readonly season: PerformanceSeason }) {
  const format = (amountMinor: number | null): string =>
    amountMinor === null ? NULL_DISPLAY : formatMoney(amountMinor, season.currency);
  const dailySign = season.dailyPnlMinor !== null && season.dailyPnlMinor > 0 ? "+" : "";
  const items = [
    { key: "nav", label: `NAV (${season.currency})`, value: format(season.navMinor) },
    { key: "dailyPnl", label: "Lãi/lỗ trong ngày", value: `${dailySign}${format(season.dailyPnlMinor)}` },
    { key: "cash", label: "Tiền mặt", value: format(season.cashMinor) },
    { key: "positions", label: "Cổ phiếu", value: format(season.positionsMinor) },
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 border-t pt-2" data-testid="season-summary">
      {items.map((item) => (
        <div key={item.key} data-metric={item.key}>
          <dt className="text-[11px] text-muted-foreground">{item.label}</dt>
          <dd className="figures font-medium">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
