import type { BaseAccountDetail, DerivativesAccountDetail, Quote } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";
import { formatNumber } from "../../../lib/format-number";
import { useQuotesSnapshot } from "../../../market/use-quotes-snapshot";
import { useSeedQuotes } from "../../../market/use-seed-quotes";
import { useRealtime } from "../../../realtime/RealtimeProvider";
import { quoteChannelFor } from "../../../realtime/use-quote";
import { valuePosition } from "../../../trading/portfolio";
import { useAccountDetail, useAccounts } from "../../../trading/use-trading";

const PERCENT_SCALE = 100;
const PERCENT_DECIMALS = 2;

interface BaseOverviewMetrics {
  readonly nav: number;
  readonly cash: number;
  readonly intradayPnl: number;
  readonly totalPnl: number;
  readonly totalPnlPct: number | null;
}

function computeBaseOverview(account: BaseAccountDetail, quotesBySymbol: ReadonlyMap<string, Quote>): BaseOverviewMetrics {
  const cash = account.cash.available + account.cash.held;
  let positionsValue = 0;
  let intradayPnl = 0;

  for (const position of account.positions) {
    const quote = quotesBySymbol.get(position.symbol);
    const valuation = valuePosition({ position, quote });
    positionsValue += valuation.marketValue ?? valuation.totalQuantity * position.avgCost;

    const previousPrice = quote?.ref ?? position.lastClose;
    if (valuation.marketPrice !== null && previousPrice !== null) {
      intradayPnl += valuation.totalQuantity * (valuation.marketPrice - previousPrice);
    }
  }

  const nav = cash + positionsValue;
  const totalPnl = nav - account.initialCash;
  const totalPnlPct = account.initialCash > 0 ? (totalPnl / account.initialCash) * PERCENT_SCALE : null;
  return { nav, cash, intradayPnl, totalPnl, totalPnlPct };
}

function pnlColorClass(value: number): string {
  if (value > 0) return "text-up";
  if (value < 0) return "text-down";
  return "text-muted-foreground";
}

function formatSignedVnd(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatNumber(Math.round(value))} đ`;
}

function formatSignedPct(pct: number | null): string {
  if (pct === null) return "";
  const sign = pct > 0 ? "+" : "";
  return ` (${sign}${pct.toFixed(PERCENT_DECIMALS).replace(".", ",")}%)`;
}

function useSubscribedPositionQuotes(symbols: readonly string[]): ReadonlyMap<string, Quote> {
  const { client } = useRealtime();
  const joined = useMemo(() => symbols.join(","), [symbols]);
  useSeedQuotes(joined);

  useEffect(() => {
    if (!client || symbols.length === 0) return;
    return client.subscribe(symbols.map(quoteChannelFor));
  }, [client, symbols]);

  const quotes = useQuotesSnapshot(symbols);
  return useMemo(() => new Map(quotes.map((quote) => [quote.sym, quote])), [quotes]);
}

interface AccountOverviewBodyProperties {
  readonly overview: BaseOverviewMetrics;
  readonly positionCount: number;
  readonly derivativesDetail: DerivativesAccountDetail | undefined;
}

function AccountOverviewBody({ overview, positionCount, derivativesDetail }: AccountOverviewBodyProperties) {
  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="flex items-baseline justify-between">
        <span className="text-muted-foreground">NAV (Cơ sở)</span>
        <span className="figures text-base font-semibold">{formatNumber(Math.round(overview.nav))} đ</span>
      </div>
      <dl className="grid grid-cols-2 gap-2 border-t pt-2">
        <div>
          <dt className="text-muted-foreground">Lãi/lỗ trong phiên</dt>
          <dd className={`figures font-medium ${pnlColorClass(overview.intradayPnl)}`}>
            {formatSignedVnd(overview.intradayPnl)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Lãi/lỗ tổng</dt>
          <dd className={`figures font-medium ${pnlColorClass(overview.totalPnl)}`}>
            {formatSignedVnd(overview.totalPnl)}
            {formatSignedPct(overview.totalPnlPct)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Tiền mặt</dt>
          <dd className="figures font-medium">{formatNumber(overview.cash)} đ</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Vị thế mở</dt>
          <dd className="figures font-medium">{positionCount} mã</dd>
        </div>
      </dl>
      {derivativesDetail && (
        <div className="flex items-center justify-between border-t pt-2">
          <span className="text-muted-foreground">NAV Phái sinh</span>
          <span className="figures font-medium">{formatNumber(derivativesDetail.margin.netAsset)} đ</span>
        </div>
      )}
      <div className="mt-auto border-t pt-2 text-right">
        <Link to="/trade" className="text-primary hover:underline">
          Mở giao dịch →
        </Link>
      </div>
    </div>
  );
}

export function AccountOverviewWidget() {
  const accountsQuery = useAccounts();
  const activeBase = useMemo(
    () => accountsQuery.data?.find((account) => account.kind === "base" && account.status === "active"),
    [accountsQuery.data],
  );
  const activeDerivatives = useMemo(
    () => accountsQuery.data?.find((account) => account.kind === "derivatives" && account.status === "active"),
    [accountsQuery.data],
  );

  const baseDetailQuery = useAccountDetail(activeBase?.id);
  const derivativesDetailQuery = useAccountDetail(activeDerivatives?.id);

  const baseDetail = baseDetailQuery.data?.kind === "base" ? baseDetailQuery.data : undefined;
  const derivativesDetail =
    derivativesDetailQuery.data?.kind === "derivatives" ? derivativesDetailQuery.data : undefined;

  const symbols = useMemo(() => baseDetail?.positions.map((pos) => pos.symbol) ?? [], [baseDetail]);
  const quotesBySymbol = useSubscribedPositionQuotes(symbols);
  const overview = useMemo(
    () => (baseDetail ? computeBaseOverview(baseDetail, quotesBySymbol) : null),
    [baseDetail, quotesBySymbol],
  );

  if (accountsQuery.isLoading || (activeBase && baseDetailQuery.isLoading)) {
    return <p className="text-xs text-muted-foreground">Đang tải thông tin tài khoản…</p>;
  }
  if (accountsQuery.isError || baseDetailQuery.isError) {
    return <p role="status" className="text-xs text-destructive">Không tải được thông tin tài khoản.</p>;
  }
  if (!overview) {
    return <p className="text-xs text-muted-foreground">Chưa có tài khoản giao dịch.</p>;
  }

  return (
    <AccountOverviewBody
      overview={overview}
      positionCount={baseDetail?.positions.length ?? 0}
      derivativesDetail={derivativesDetail}
    />
  );
}
