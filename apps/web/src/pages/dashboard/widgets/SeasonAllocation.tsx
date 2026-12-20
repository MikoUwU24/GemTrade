import { quoteUnitsOf, type Position, type Quote } from "@gemtrade/contracts";
import { useCallback, useMemo } from "react";
import { formatMoney } from "../../../format/money";
import { useQuotesSnapshot } from "../../../market/use-quotes-snapshot";
import { useSeedQuotes } from "../../../market/use-seed-quotes";
import { useAccountDetail } from "../../../trading/use-trading";
import { AllocationBarList, toAllocationSlices } from "./AllocationBarList";

const CASH_LABEL = "Tiền mặt";
const NO_POSITIONS: readonly Position[] = [];

/** Wallet minor units; prices are in the exchange's quote unit while `avgCost` already is in minor units. */
function positionValueMinor(position: Position, quote: Quote | undefined): number {
  const quantity = position.available + position.held + position.pending;
  const price = quote && quote.px > 0 ? quote.px : position.lastClose;
  if (price === null) return quantity * position.avgCost;
  return Math.floor((quantity * price) / quoteUnitsOf(position.symbol).priceDivisor);
}

/** BR-199: cash and each holding of a season account, in the season currency. */
export function SeasonAllocation({ accountId }: { readonly accountId: string }) {
  const detailQuery = useAccountDetail(accountId);
  const detail = detailQuery.data?.kind === "international" ? detailQuery.data : undefined;
  const positions = detail?.positions ?? NO_POSITIONS;
  const symbols = useMemo(() => positions.map((position) => position.symbol), [positions]);
  useSeedQuotes(symbols.join(","));
  const quotes = useQuotesSnapshot(symbols);
  const currency = detail?.season?.currency ?? "USD";
  const formatValue = useCallback((value: number) => formatMoney(value, currency), [currency]);

  if (detailQuery.isError) {
    return <p role="alert" className="text-xs text-destructive">Không tải được phân bổ danh mục.</p>;
  }
  if (!detail?.season) return <p className="text-xs text-muted-foreground">Đang tải phân bổ danh mục…</p>;

  const quoteBySymbol = new Map(quotes.map((quote) => [quote.sym, quote]));
  const cash = detail.wallets.reduce((total, wallet) => total + wallet.available + wallet.held, 0);
  const slices = toAllocationSlices(
    new Map([
      [CASH_LABEL, cash],
      ...positions.map(
        (position) => [position.symbol, positionValueMinor(position, quoteBySymbol.get(position.symbol))] as const,
      ),
    ]),
  );
  return <AllocationBarList slices={slices} formatValue={formatValue} />;
}
