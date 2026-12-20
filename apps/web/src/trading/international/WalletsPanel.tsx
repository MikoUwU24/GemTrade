import {
  quoteUnitsOf,
  WALLET_CURRENCIES,
  type InternationalAccountDetail,
  type Position,
  type WalletBalance,
  type WalletCurrency,
} from "@gemtrade/contracts";
import { useMemo } from "react";
import { Button } from "../../components/ui/button";
import { formatMoney } from "../../format/money";
import { displaySymbolRoot } from "../../international/exchange-label";
import { FreshnessBadge, FreshPrice } from "../../international/FreshnessBadge";
import { createSymbolPriceFormatter, internationalMarketOf } from "../../international/market-display";
import { formatNumber } from "../../lib/format-number";
import { useSeedQuotes } from "../../market/use-seed-quotes";
import { useQuote } from "../../realtime/use-quote";

export interface WalletsPanelProperties {
  readonly account: InternationalAccountDetail;
  readonly onOpenFx?: () => void;
}

/** A season account holds one wallet, in the season currency (BR-199); a personal one shows all four. */
function resolveWallets(
  wallets: readonly WalletBalance[],
  currencies: readonly WalletCurrency[],
): readonly WalletBalance[] {
  const byCurrency = new Map<WalletCurrency, WalletBalance>(wallets.map((wallet) => [wallet.currency, wallet]));
  return currencies.map(
    (currency) => byCurrency.get(currency) ?? { currency, available: 0, held: 0 },
  );
}

function formatAccountNav(account: InternationalAccountDetail): string {
  if (account.season) return formatMoney(account.season.navMinor, account.season.currency);
  return account.navUsdCents === null ? "—" : formatMoney(account.navUsdCents, "USD");
}

function WalletCard({ wallet }: { readonly wallet: WalletBalance }) {
  return (
    <div className="rounded-md border p-2.5 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-semibold">{wallet.currency}</span>
        <span className="font-medium">{formatMoney(wallet.available, wallet.currency)}</span>
      </div>
      <div className="mt-1 flex items-center justify-between text-muted-foreground">
        <span>Phong tỏa</span>
        <span>{formatMoney(wallet.held, wallet.currency)}</span>
      </div>
    </div>
  );
}

/** Average cost and value are wallet minor units (pence, yen); the price keeps the exchange's quote unit (D3). */
function PositionRow({ position }: { readonly position: Position }) {
  const quote = useQuote(position.symbol);
  const market = internationalMarketOf(position.symbol) ?? "us";
  const { currency, priceDivisor } = quoteUnitsOf(position.symbol);
  const formatPrice = useMemo(() => createSymbolPriceFormatter(position.symbol), [position.symbol]);
  const formatValue = useMemo(() => (amountMinor: number) => formatMoney(amountMinor, currency), [currency]);
  const totalQuantity = position.available + position.held + position.pending;
  const marketPrice = quote && quote.px > 0 ? quote.px : null;
  const marketValue = marketPrice !== null ? Math.floor((totalQuantity * marketPrice) / priceDivisor) : null;

  return (
    <tr className="border-t">
      <td className="py-2 pr-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{displaySymbolRoot(position.symbol)}</span>
          <FreshnessBadge freshness={quote?.freshness} market={market} />
        </div>
      </td>
      <td className="py-2 pr-2 text-right">{formatNumber(position.available)}</td>
      <td className="py-2 pr-2 text-right">{formatNumber(position.held)}</td>
      <td className="py-2 pr-2 text-right">{formatNumber(position.pending)}</td>
      <td className="py-2 pr-2 text-right">{formatValue(position.avgCost)}</td>
      <td className="py-2 pr-2 text-right">
        <FreshPrice price={marketPrice} freshness={quote?.freshness} formatPrice={formatPrice} />
      </td>
      <td className="py-2 text-right">
        <FreshPrice price={marketValue} freshness={quote?.freshness} formatPrice={formatValue} />
      </td>
    </tr>
  );
}

function PositionsTable({ positions }: { readonly positions: readonly Position[] }) {
  if (positions.length === 0) {
    return <p className="py-4 text-center text-xs text-muted-foreground">Chưa có vị thế.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1.5 pr-2">Mã</th>
            <th className="py-1.5 pr-2 text-right">Khả dụng</th>
            <th className="py-1.5 pr-2 text-right">Phong tỏa</th>
            <th className="py-1.5 pr-2 text-right">Chờ về</th>
            <th className="py-1.5 pr-2 text-right">Giá vốn</th>
            <th className="py-1.5 pr-2 text-right">Giá hiện tại</th>
            <th className="py-1.5 text-right">Giá trị</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((position) => (
            <PositionRow key={position.symbol} position={position} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WalletsPanel({ account, onOpenFx }: WalletsPanelProperties) {
  const positionSymbols = useMemo(
    () => account.positions.map((position) => position.symbol).join(","),
    [account.positions],
  );
  useSeedQuotes(positionSymbols);
  const wallets = useMemo(
    () => resolveWallets(account.wallets, account.season ? [account.season.currency] : WALLET_CURRENCIES),
    [account.wallets, account.season],
  );

  return (
    <section className="panel flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="text-sm font-semibold">Ví ngoại tệ &amp; Danh mục</h2>
          <span className="text-xs text-muted-foreground">
            Tổng tài sản (NAV): <strong className="text-foreground">{formatAccountNav(account)}</strong>
          </span>
        </div>
        {onOpenFx && (
          <Button type="button" variant="outline" size="sm" onClick={onOpenFx}>
            Đổi tiền
          </Button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {wallets.map((wallet) => (
          <WalletCard key={wallet.currency} wallet={wallet} />
        ))}
      </div>

      <PositionsTable positions={account.positions} />
    </section>
  );
}
