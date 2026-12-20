import { SCREEN_PAGE_MAX, type Position, type Quote, type ScreenQuery, type ScreenRow } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { formatNumber } from "../../../lib/format-number";
import { useQuotesSnapshot } from "../../../market/use-quotes-snapshot";
import { valuePosition } from "../../../trading/portfolio";
import { useAccountDetail, useAccounts } from "../../../trading/use-trading";
import { useScreenerApi } from "../../screener/use-screener";
import { AllocationBarList, toAllocationSlices, type AllocationSlice } from "./AllocationBarList";
import { SeasonAllocation } from "./SeasonAllocation";

const OTHER_INDUSTRY = "Khác";
const INDUSTRY_STALE_MS = 300_000;

const formatVnd = (value: number): string => `${formatNumber(Math.round(value))} đ`;

const INDUSTRY_QUERY: ScreenQuery = {
  conditions: [],
  sort: { field: "market_cap", direction: "desc" },
  columns: ["industry"],
  limit: SCREEN_PAGE_MAX,
  offset: 0,
};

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

  for (const position of positions) {
    const valuation = valuePosition({ position, quote: quoteBySymbol.get(position.symbol) });
    const value = valuation.marketValue ?? valuation.totalQuantity * position.avgCost;
    if (value <= 0) continue;
    const industry = industryBySymbol.get(position.symbol) ?? OTHER_INDUSTRY;
    totals.set(industry, (totals.get(industry) ?? 0) + value);
  }

  return toAllocationSlices(totals);
}

export function AllocationWidget({ accountId }: { readonly accountId?: string }) {
  const accountsQuery = useAccounts();
  const targetAccount = useMemo(
    () =>
      (accountId ? accountsQuery.data?.find((account) => account.id === accountId) : undefined) ??
      accountsQuery.data?.find(
        (account) => account.purpose === "personal" && account.kind === "base" && account.status === "active",
      ),
    [accountId, accountsQuery.data],
  );
  const detailQuery = useAccountDetail(targetAccount?.kind === "base" ? targetAccount.id : undefined);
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

  if (accountsQuery.isLoading || (targetAccount?.kind === "base" && detailQuery.isLoading)) {
    return <p className="text-xs text-muted-foreground">Đang tải phân bổ danh mục…</p>;
  }
  if (accountsQuery.isError || detailQuery.isError) {
    return <p role="alert" className="text-xs text-destructive">Không tải được phân bổ danh mục.</p>;
  }
  if (targetAccount?.kind === "derivatives") {
    return <p className="text-xs text-muted-foreground">Phân bổ cổ phiếu chỉ áp dụng cho tài khoản cơ sở.</p>;
  }
  if (targetAccount?.kind === "international") return <SeasonAllocation accountId={targetAccount.id} />;
  if (slices.length === 0) {
    return <p className="text-xs text-muted-foreground">Chưa có cổ phiếu trong danh mục.</p>;
  }

  return <AllocationBarList slices={slices} formatValue={formatVnd} />;
}
