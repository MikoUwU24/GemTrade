import type { StatementsResponse } from "@gemtrade/contracts";

const BILLION = 1_000_000_000;
const ONE_DECIMAL = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const PERCENT = new Intl.NumberFormat("vi-VN", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const RATIO = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** VND as billions with one decimal in vi-VN ("1.234,5"); null as "—". */
export function formatBillions(value: number | null): string {
  return value === null ? "—" : ONE_DECIMAL.format(value / BILLION);
}

/** A decimal fraction (0.153) as a percentage ("15,3%"); null as "—". */
export function formatPercent(value: number | null): string {
  return value === null ? "—" : PERCENT.format(value);
}

export function formatRatio(value: number | null): string {
  return value === null ? "—" : RATIO.format(value);
}

type Period = StatementsResponse["periods"][number];

export function periodLabel(period: Pick<Period, "fiscalYear" | "fiscalQuarter">): string {
  return period.fiscalQuarter === 0 ? String(period.fiscalYear) : `Q${String(period.fiscalQuarter)}/${String(period.fiscalYear)}`;
}

/** "dd/MM/yyyy" from an ISO calendar date. */
export function formatIsoDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day ?? ""}/${month ?? ""}/${year ?? ""}`;
}
