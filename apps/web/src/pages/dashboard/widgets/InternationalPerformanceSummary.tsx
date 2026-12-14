import type { PerformanceInternational } from "@gemtrade/contracts";
import { formatMoney } from "../../../format/money";

const NULL_DISPLAY = "—";

const MARKET_LABELS: Readonly<Record<string, string>> = {
  us: "Cổ phiếu Mỹ",
  cash: "Tiền mặt",
};

type AllocationItems = PerformanceInternational["allocationByMarket"];

function formatSignedUsd(valueUsdCents: number | null): string {
  if (valueUsdCents === null) return NULL_DISPLAY;
  const sign = valueUsdCents > 0 ? "+" : "";
  return `${sign}${formatMoney(valueUsdCents, "USD")}`;
}

function AllocationList({
  title,
  items,
  labelFor,
}: {
  readonly title: string;
  readonly items: AllocationItems;
  readonly labelFor: (key: string) => string;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-0.5">
      <h4 className="text-[11px] text-muted-foreground">{title}</h4>
      {items.length === 0 ? (
        <p className="text-muted-foreground">{NULL_DISPLAY}</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {items.map((item) => (
            <li key={item.key} className="flex justify-between gap-3">
              <span>{labelFor(item.key)}</span>
              <span className="figures">{formatMoney(item.valueUsdCents, "USD")}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const marketLabel = (key: string): string => MARKET_LABELS[key] ?? key;
const currencyLabel = (key: string): string => key;

/** BR-198: USD NAV, daily P&L, allocation by market and currency, and the benchmark note. */
export function InternationalPerformanceSummary({
  summary,
}: {
  readonly summary: PerformanceInternational;
}) {
  return (
    <div className="flex flex-col gap-2 border-t pt-2" data-testid="international-summary">
      <dl className="grid grid-cols-2 gap-2">
        <div data-metric="navUsd">
          <dt className="text-[11px] text-muted-foreground">NAV (USD)</dt>
          <dd className="figures font-medium">
            {summary.navUsdCents === null ? NULL_DISPLAY : formatMoney(summary.navUsdCents, "USD")}
          </dd>
        </div>
        <div data-metric="dailyPnlUsd">
          <dt className="text-[11px] text-muted-foreground">Lãi/lỗ trong ngày</dt>
          <dd className="figures font-medium">{formatSignedUsd(summary.dailyPnlUsdCents)}</dd>
        </div>
      </dl>
      <div className="grid grid-cols-2 gap-3">
        <AllocationList
          title="Phân bổ theo thị trường"
          items={summary.allocationByMarket}
          labelFor={marketLabel}
        />
        <AllocationList
          title="Phân bổ theo tiền tệ"
          items={summary.allocationByCurrency}
          labelFor={currencyLabel}
        />
      </div>
      <p className="text-[11px] text-muted-foreground">{summary.benchmarkNote}</p>
    </div>
  );
}
