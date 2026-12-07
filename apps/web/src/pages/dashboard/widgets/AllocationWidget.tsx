import { SCREEN_PAGE_MAX, type Position, type Quote, type ScreenQuery, type ScreenRow } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { formatNumber } from "../../../lib/format-number";
import { useQuotesSnapshot } from "../../../market/use-quotes-snapshot";
import { valuePosition } from "../../../trading/portfolio";
import { useAccountDetail, useAccounts } from "../../../trading/use-trading";
import { useScreenerApi } from "../../screener/use-screener";

const PERCENT_SCALE = 100;
const PERCENT_DECIMALS = 1;
const OTHER_INDUSTRY = "Khác";
const INDUSTRY_STALE_MS = 300_000;

const INDUSTRY_QUERY: ScreenQuery = {
  conditions: [],
  sort: { field: "market_cap", direction: "desc" },
  columns: ["industry"],
  limit: SCREEN_PAGE_MAX,
  offset: 0,
};

interface AllocationSlice {
  readonly industry: string;
  readonly value: number;
  readonly sharePct: number;
}

function computeAllocationSlices(
  positions: readonly Position[],
  rows: readonly ScreenRow[],
  quotes: readonly Quote[],
): readonly AllocationSlice[] {
  if (positions.length === 0) return [];
  const industryBySymbol = new Map<string, string>();
  for (const row of rows) {
    if (row.industry) industryBySymbol.set(row.symbol, row.industry);
  }
  const quoteBySymbol = new Map(quotes.map((quote) => [quote.sym, quote]));
  const totals = new Map<string, number>();
  let grandTotal = 0;

  for (const position of positions) {
    const valuation = valuePosition({ position, quote: quoteBySymbol.get(position.symbol) });
    const value = valuation.marketValue ?? valuation.totalQuantity * position.avgCost;
    if (value <= 0) continue;
    const industry = industryBySymbol.get(position.symbol) ?? OTHER_INDUSTRY;
    totals.set(industry, (totals.get(industry) ?? 0) + value);
    grandTotal += value;
  }

  if (grandTotal <= 0) return [];
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([industry, value]) => ({
      industry,
      value,
      sharePct: (value / grandTotal) * PERCENT_SCALE,
    }));
}

function AllocationBarList({ slices }: { readonly slices: readonly AllocationSlice[] }) {
  return (
    <ul className="flex flex-col gap-2.5 text-xs">
      {slices.map((slice) => (
        <li key={slice.industry} className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{slice.industry}</span>
            <span className="figures shrink-0 text-muted-foreground">
              {slice.sharePct.toFixed(PERCENT_DECIMALS).replace(".", ",")}% ({formatNumber(Math.round(slice.value))} đ)
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.min(PERCENT_SCALE, slice.sharePct)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AllocationWidget() {
  const accountsQuery = useAccounts();
  const activeBase = useMemo(
    () => accountsQuery.data?.find((account) => account.kind === "base" && account.status === "active"),
    [accountsQuery.data],
  );
  const detailQuery = useAccountDetail(activeBase?.id);
  const positions = useMemo(
    () => (detailQuery.data?.kind === "base" ? detailQuery.data.positions : []),
    [detailQuery.data],
  );

  const screenerApi = useScreenerApi();
  const industryQuery = useQuery({
    queryKey: ["screener", "industries"],
    queryFn: () => screenerApi.runScreen(INDUSTRY_QUERY),
    enabled: positions.length > 0,
    staleTime: INDUSTRY_STALE_MS,
  });

  const symbols = useMemo(() => positions.map((pos) => pos.symbol), [positions]);
  const quotes = useQuotesSnapshot(symbols);
  const slices = useMemo(
    () => computeAllocationSlices(positions, industryQuery.data?.rows ?? [], quotes),
    [positions, industryQuery.data, quotes],
  );

  if (accountsQuery.isLoading || (activeBase && detailQuery.isLoading)) {
    return <p className="text-xs text-muted-foreground">Đang tải phân bổ danh mục…</p>;
  }
  if (accountsQuery.isError || detailQuery.isError) {
    return <p role="status" className="text-xs text-destructive">Không tải được phân bổ danh mục.</p>;
  }
  if (slices.length === 0) {
    return <p className="text-xs text-muted-foreground">Chưa có cổ phiếu trong danh mục.</p>;
  }

  return <AllocationBarList slices={slices} />;
}
