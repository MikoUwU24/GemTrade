import type { PeriodKey, PeriodReturns } from "@gemtrade/contracts";
import { priceColorClass } from "../pages/board/price-color";
import { formatSignedPercent } from "./format-quote";

const PERIOD_LABEL: Readonly<Record<PeriodKey, string>> = {
  "1D": "1 ngày",
  "5D": "5 ngày",
  "1M": "1 tháng",
  "3M": "3 tháng",
  "6M": "6 tháng",
  YTD: "Từ đầu năm",
  "1Y": "1 năm",
  "5Y": "5 năm",
  ALL: "Tất cả",
};

function toneOf(value: number | null): string {
  if (value === null || value === 0) return "";
  return priceColorClass(value > 0 ? "up" : "down");
}

interface PerformanceStripProperties {
  readonly returns: PeriodReturns;
  readonly periods: readonly PeriodKey[];
}

/** Percent change per period; "—" when the stored history is too short (BR-204). */
export function PerformanceStrip({ returns, periods }: PerformanceStripProperties) {
  return (
    <dl aria-label="Hiệu suất" className="flex flex-wrap gap-2">
      {periods.map((period) => {
        const value = returns[period];
        return (
          <div key={period} className="min-w-24 flex-1 rounded-md bg-accent/50 px-3 py-2 text-center">
            <dt className="text-xs text-muted-foreground">{PERIOD_LABEL[period]}</dt>
            <dd className={`figures text-sm font-semibold ${toneOf(value)}`}>{value === null ? "—" : formatSignedPercent(value)}</dd>
          </div>
        );
      })}
    </dl>
  );
}
