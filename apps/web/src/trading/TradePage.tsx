import {
  isInternationalMarket,
  MARKET_TIME_ZONE,
  type AccountDetail,
  type AccountKind,
  type AccountSummary,
  type InternationalAccountDetail,
  type InternationalMarket,
  type MeSeasonSummary,
  type Order,
  type OrderSide,
  type TradingInfo,
} from "@gemtrade/contracts";
import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { ApiError } from "../api/client";
import { messageForError } from "../auth/error-messages";
import { useMe } from "../auth/use-me";
import { internationalMarketOf } from "../international/market-display";
import { SourceAttribution } from "../international/SourceAttribution";
import {
  isTradableInSeason,
  seasonDefaultSymbol,
  seasonScopeNote,
} from "../pages/seasons/season-display";
import { useMySeasons } from "../pages/seasons/use-seasons";
import { useQuote } from "../realtime/use-quote";
import { ConditionalOrdersPanel } from "./ConditionalOrdersPanel";
import { DerivativesPanel } from "./DerivativesPanel";
import { InitialSideContext } from "./initial-side";
import { DegradedBanner } from "./international/DegradedBanner";
import { FxDialog } from "./international/FxDialog";
import { FxOrdersList } from "./international/FxOrdersList";
import { OpenInternationalCard } from "./international/OpenInternationalCard";
import { EuJpOrderForm } from "./international/EuJpOrderForm";
import { UsOrderForm } from "./international/UsOrderForm";
import { WalletsPanel } from "./international/WalletsPanel";
import { OrderBook } from "./OrderBook";
import { OrderForm } from "./OrderForm";
import { PeriodSelect } from "./PeriodSelect";
import { Portfolio } from "./PortfolioPanel";
import { TicketQuote } from "./TicketQuote";
import { ResetAccountDialog } from "./ResetAccountDialog";
import type { TicketContext } from "./order-ticket";
import { useAccountDetail, useAccounts, useFxOrders, useOrderEvents, useOrders, useTradingInfo } from "./use-trading";

export interface TradePageProperties {
  readonly initialSymbol?: string;
  /** Side the ticket opens on (from the B/S shortcut); buy when omitted. */
  readonly initialSide?: OrderSide;
  /** Called when the user picks another base symbol, so the route can keep `?symbol=` in sync. */
  readonly onBaseSymbolChange?: (symbol: string) => void;
}

const DEFAULT_BASE_SYMBOL = "FPT";
const DEFAULT_DERIVATIVES_SYMBOL = "VN30F1M";
const DEFAULT_INTERNATIONAL_SYMBOL = "AAPL.US";

function buildTicketContext(detail: AccountDetail, info: TradingInfo, symbol: string): TicketContext {
  if (detail.kind === "derivatives") {
    return { info, cashAvailable: detail.margin.marginAvailable, position: undefined };
  }
  const position = detail.positions.find((item) => item.symbol === symbol);
  const cashAvailable =
    detail.kind === "international"
      ? (detail.wallets.find((wallet) => wallet.currency === "USD")?.available ?? 0)
      : detail.cash.available;
  return { info, cashAvailable, position };
}

function tradingInfoErrorMessage(error: Error, symbol: string): string {
  return error instanceof ApiError && error.code === "INSTRUMENT_NOT_FOUND"
    ? `Không tìm thấy thông tin giao dịch cho mã ${symbol}.`
    : messageForError(error);
}

function KindToggle({
  kind,
  onChange,
}: {
  readonly kind: AccountKind;
  readonly onChange: (nextKind: AccountKind) => void;
}) {
  const selectBase = useCallback(() => onChange("base"), [onChange]);
  const selectDerivatives = useCallback(() => onChange("derivatives"), [onChange]);
  const selectInternational = useCallback(() => onChange("international"), [onChange]);
  return (
    <div className="flex gap-1 rounded-md border p-0.5 text-xs">
      <button
        type="button"
        aria-pressed={kind === "base"}
        onClick={selectBase}
        className={`rounded px-3 py-1 font-medium ${kind === "base" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
      >
        Cơ sở
      </button>
      <button
        type="button"
        aria-pressed={kind === "derivatives"}
        onClick={selectDerivatives}
        className={`rounded px-3 py-1 font-medium ${kind === "derivatives" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
      >
        Phái sinh
      </button>
      <button
        type="button"
        aria-pressed={kind === "international"}
        onClick={selectInternational}
        className={`rounded px-3 py-1 font-medium ${kind === "international" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
      >
        Quốc tế
      </button>
    </div>
  );
}

function AccountToolbar({
  kind,
  onKindChange,
  kindAccounts,
  selectedAccount,
  seasonNamesById,
  onSelectPeriod,
  onResetSuccess,
}: {
  readonly kind: AccountKind;
  readonly onKindChange: (nextKind: AccountKind) => void;
  readonly kindAccounts: readonly AccountSummary[];
  readonly selectedAccount: AccountSummary | undefined;
  readonly seasonNamesById: ReadonlyMap<string, string>;
  readonly onSelectPeriod: (accountId: string) => void;
  readonly onResetSuccess: (newAccountId: string) => void;
}) {
  // Ruling 16: periods and reset belong to personal base/international accounts; competition accounts
  // can appear for either kind and cannot be reset.
  const isBaseOrIntl = kind === "base" || kind === "international";
  const hasCompetition = kindAccounts.some((account) => account.purpose === "competition");
  const showAccountSelect = selectedAccount !== undefined && (isBaseOrIntl || hasCompetition);
  const showReset = selectedAccount !== undefined && isBaseOrIntl && selectedAccount.purpose === "personal";
  const resetTimeZone = kind === "international" ? MARKET_TIME_ZONE.us : MARKET_TIME_ZONE.vn;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <KindToggle kind={kind} onChange={onKindChange} />
        {showAccountSelect && (
          <PeriodSelect
            accounts={kindAccounts}
            selectedId={selectedAccount.id}
            seasonNamesById={seasonNamesById}
            onSelect={onSelectPeriod}
          />
        )}
      </div>
      {showReset && (
        <ResetAccountDialog
          account={selectedAccount}
          timeZone={resetTimeZone}
          onResetSuccess={onResetSuccess}
        />
      )}
    </div>
  );
}

function SymbolPicker({
  symbol,
  onChange,
}: {
  readonly symbol: string;
  readonly onChange: (nextSymbol: string) => void;
}) {
  const [draft, setDraft] = useState(symbol);
  useEffect(() => {
    setDraft(symbol);
  }, [symbol]);
  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setDraft(event.target.value.toUpperCase());
  }, []);
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const nextSymbol = draft.trim().toUpperCase();
      if (nextSymbol.length > 0 && nextSymbol !== symbol) {
        onChange(nextSymbol);
      }
    },
    [draft, symbol, onChange],
  );
  return (
    <form onSubmit={handleSubmit} className="flex items-center gap-2 text-xs">
      <label className="flex items-center gap-2">
        <span className="text-muted-foreground">Mã CK</span>
        <input
          type="text"
          value={draft}
          onChange={handleChange}
          className="w-28 rounded-md border bg-background px-2.5 py-1 text-sm uppercase"
        />
      </label>
      <button type="submit" className="rounded-md border px-2 py-1 text-xs font-medium hover:bg-muted">
        Tìm
      </button>
    </form>
  );
}

function inactiveTicketMessage(
  selectedAccount: AccountSummary,
  seasonStatus: string | undefined,
): string | null {
  if (selectedAccount.status === "frozen") return "Tài khoản đã bị đóng băng — chỉ xem.";
  if (selectedAccount.status !== "active") return "Giai đoạn đã đóng — chỉ xem.";
  if (selectedAccount.purpose === "competition") {
    if (seasonStatus === "upcoming") return "Mùa giải chưa bắt đầu — chưa thể đặt lệnh.";
    if (seasonStatus === "finished" || seasonStatus === "cancelled") return "Mùa giải đã kết thúc — chỉ xem.";
  }
  return null;
}

type SelectedSeason = Pick<MeSeasonSummary, "market" | "seasonStatus">;

function seasonInternationalMarket(season: SelectedSeason | undefined): InternationalMarket | undefined {
  return season && isInternationalMarket(season.market) ? season.market : undefined;
}

/** BR-199: a season account trades one market in one currency, so other symbols lock the ticket. */
function outsideSeasonMessage(symbol: string, season: SelectedSeason | undefined): string | null {
  const market = seasonInternationalMarket(season);
  if (market === undefined || isTradableInSeason(symbol, market)) return null;
  return `${symbol} không thuộc mùa giải này. ${seasonScopeNote(market) ?? ""}`.trim();
}

function ticketBlockedMessage(
  account: AccountSummary,
  season: SelectedSeason | undefined,
  symbol: string,
): string | null {
  return inactiveTicketMessage(account, season?.seasonStatus) ?? outsideSeasonMessage(symbol, season);
}

function ConnectedInternationalOrderForm({
  accountId,
  symbol,
  info,
  detail,
}: {
  readonly accountId: string;
  readonly symbol: string;
  readonly info: TradingInfo;
  readonly detail: InternationalAccountDetail;
}) {
  const quote = useQuote(symbol, { subscribe: false });
  if (info.international) {
    return <EuJpOrderForm accountId={accountId} symbol={symbol} info={info} market={info.international} detail={detail} quote={quote} />;
  }
  return <UsOrderForm accountId={accountId} symbol={symbol} info={info} detail={detail} quote={quote} />;
}

/** US keeps `marketStatus` (S15 contract); EU/JP read their entry of `marketStatuses`. */
function TicketMarketBanner({ detail, symbol }: { readonly detail: InternationalAccountDetail; readonly symbol: string }) {
  const market = internationalMarketOf(symbol) ?? "us";
  const status = market === "us" ? detail.marketStatus : detail.marketStatuses[market];
  return <DegradedBanner marketStatus={status} market={market} />;
}

function TicketColumn({
  kind,
  symbol,
  onSymbolChange,
  selectedAccount,
  selectedSeason,
  detail,
  info,
  infoError,
}: {
  readonly kind: AccountKind;
  readonly symbol: string;
  readonly onSymbolChange: (nextSymbol: string) => void;
  readonly selectedAccount: AccountSummary;
  readonly selectedSeason?: SelectedSeason;
  readonly detail: AccountDetail | undefined;
  readonly info: TradingInfo | undefined;
  readonly infoError: Error | null;
}) {
  const blockedMessage = ticketBlockedMessage(selectedAccount, selectedSeason, symbol);
  const canTrade = blockedMessage === null;
  const ticketContext = useMemo(
    () => (detail && info ? buildTicketContext(detail, info, symbol) : null),
    [detail, info, symbol],
  );
  return (
    <div data-tour="ticket" className="flex flex-col gap-3">
      <TicketQuote symbol={symbol} priceScale={info?.priceScale ?? 0} />
      <div className="flex items-center justify-between panel p-3">
        <span className="text-sm font-medium">Phiếu lệnh</span>
        <SymbolPicker symbol={symbol} onChange={onSymbolChange} />
      </div>
      {canTrade && kind === "international" && detail?.kind === "international" && info ? (
        <ConnectedInternationalOrderForm accountId={selectedAccount.id} symbol={symbol} info={info} detail={detail} />
      ) : canTrade && kind !== "international" && ticketContext ? (
        <OrderForm accountId={selectedAccount.id} accountKind={kind} symbol={symbol} context={ticketContext} onSelectSymbol={onSymbolChange} />
      ) : canTrade && infoError ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {tradingInfoErrorMessage(infoError, symbol)}
        </div>
      ) : (
        <div className="panel p-4 text-sm text-muted-foreground">
          {blockedMessage ?? "Đang tải thông tin giao dịch…"}
        </div>
      )}
    </div>
  );
}

/** F-26 / FR1: conditional orders run on base and derivatives accounts (not international). */
function conditionalTabFor(input: {
  readonly kind: AccountKind;
  readonly accountId: string;
  readonly orders: readonly Order[];
  readonly canCancel: boolean;
}) {
  if (input.kind === "international") return undefined;
  return {
    label: "Lệnh điều kiện",
    content: (
      <ConditionalOrdersPanel
        accountId={input.accountId}
        accountKind={input.kind}
        orders={input.orders}
        canCancel={input.canCancel}
      />
    ),
  };
}

function InternationalOverview({
  detail,
  canTrade,
}: {
  readonly detail: InternationalAccountDetail;
  readonly canTrade: boolean;
}) {
  const [fxOpen, setFxOpen] = useState(false);
  const fxOrdersQuery = useFxOrders();
  const handleOpenFx = useCallback(() => setFxOpen(true), []);
  return (
    <>
      <WalletsPanel account={detail} onOpenFx={canTrade ? handleOpenFx : undefined} />
      <FxOrdersList orders={fxOrdersQuery.data ?? []} canCancel={canTrade} />
      <FxDialog open={fxOpen} onOpenChange={setFxOpen} wallets={detail.wallets} />
    </>
  );
}

/** A season has a single wallet, so it offers no exchange and no exchange history (BR-199). */
function InternationalPanel({
  detail,
  canTrade,
}: {
  readonly detail: InternationalAccountDetail;
  readonly canTrade: boolean;
}) {
  return detail.season ? <WalletsPanel account={detail} /> : <InternationalOverview detail={detail} canTrade={canTrade} />;
}

function AccountPanel({ kind, detail, canTrade }: { readonly kind: AccountKind; readonly detail: AccountDetail | undefined; readonly canTrade: boolean }) {
  if (kind === "derivatives") return detail?.kind === "derivatives" ? <DerivativesPanel account={detail} canTrade={canTrade} /> : null;
  if (kind === "international") {
    return detail?.kind === "international" ? <InternationalPanel detail={detail} canTrade={canTrade} /> : null;
  }
  return detail?.kind === "base" ? <Portfolio account={detail} canTrade={canTrade} /> : null;
}

interface TradeWorkspaceProperties {
  readonly kind: AccountKind;
  readonly symbol: string;
  readonly onSymbolChange: (nextSymbol: string) => void;
  readonly selectedAccount: AccountSummary;
  readonly selectedSeason?: SelectedSeason;
  readonly detail: AccountDetail | undefined;
  readonly info: TradingInfo | undefined;
  readonly infoError: Error | null;
}

function TradeWorkspace({
  kind,
  symbol,
  onSymbolChange,
  selectedAccount,
  selectedSeason,
  detail,
  info,
  infoError,
}: TradeWorkspaceProperties) {
  const ordersQuery = useOrders(selectedAccount.id);
  const isActive = inactiveTicketMessage(selectedAccount, selectedSeason?.seasonStatus) === null;
  const orders = ordersQuery.data ?? [];
  const conditionalTab = conditionalTabFor({ kind, accountId: selectedAccount.id, orders, canCancel: isActive });
  const orderBookTimeZone = kind === "international" ? MARKET_TIME_ZONE[selectedSeason?.market ?? "us"] : MARKET_TIME_ZONE.vn;

  return (
    <div className="flex flex-col gap-3">
      {detail?.kind === "international" && <TicketMarketBanner detail={detail} symbol={symbol} />}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
        <TicketColumn
          kind={kind}
          symbol={symbol}
          onSymbolChange={onSymbolChange}
          selectedAccount={selectedAccount}
          selectedSeason={selectedSeason}
          detail={detail}
          info={info}
          infoError={infoError}
        />
        <div className="flex flex-col gap-4">
          <div data-tour="portfolio" className="flex flex-col gap-4">
            <AccountPanel kind={kind} detail={detail} canTrade={isActive} />
          </div>
          <OrderBook
            accountId={selectedAccount.id}
            accountKind={kind}
            orders={orders}
            canCancel={isActive}
            timeZone={orderBookTimeZone}
            extraTab={conditionalTab}
          />
          {kind === "international" && <SourceAttribution markets={[internationalMarketOf(symbol) ?? "us"]} />}
        </div>
      </div>
    </div>
  );
}

function useAccountSelection(kind: AccountKind) {
  const [selectedPeriodIds, setSelectedPeriodIds] = useState<Partial<Record<AccountKind, string>>>({});
  const accountsQuery = useAccounts();
  const kindAccounts = useMemo(
    () => (accountsQuery.data ?? []).filter((account) => account.kind === kind),
    [accountsQuery.data, kind],
  );
  const selectedAccount = useMemo(
    () =>
      kindAccounts.find((account) => account.id === selectedPeriodIds[kind]) ??
      kindAccounts.find((account) => account.purpose === "personal" && account.status === "active") ??
      kindAccounts.find((account) => account.status === "active") ??
      kindAccounts[0],
    [kindAccounts, selectedPeriodIds, kind],
  );
  const hasCompetition = useMemo(
    () => (accountsQuery.data ?? []).some((account) => account.purpose === "competition"),
    [accountsQuery.data],
  );
  const mySeasonsQuery = useMySeasons(hasCompetition);
  const seasonNamesById = useMemo(
    () => new Map((mySeasonsQuery.data ?? []).map((entry) => [entry.seasonId, entry.name])),
    [mySeasonsQuery.data],
  );
  const selectedSeason = useMemo(() => {
    const seasonId = selectedAccount?.seasonId;
    if (!seasonId) return undefined;
    return mySeasonsQuery.data?.find((entry) => entry.seasonId === seasonId);
  }, [mySeasonsQuery.data, selectedAccount?.seasonId]);
  const selectPeriod = useCallback(
    (accountId: string) => setSelectedPeriodIds((previous) => ({ ...previous, [kind]: accountId })),
    [kind],
  );
  return { accountsQuery, kindAccounts, selectedAccount, selectedSeason, seasonNamesById, selectPeriod };
}

/** The account kind whose ticket trades `symbol`: every international symbol goes to the international account (D1). */
function accountKindForSymbol(symbol: string | undefined): AccountKind {
  return symbol !== undefined && internationalMarketOf(symbol) !== undefined ? "international" : "base";
}

/**
 * The international slot stays empty until the user picks a symbol, so a season account can open on a
 * symbol of its own market.
 */
type TicketSymbols = Readonly<Record<Exclude<AccountKind, "international">, string> & { international?: string }>;

/**
 * One ticket symbol per account kind. `initialSymbol` (from `?symbol=`) seeds the slot of its own
 * market; the base slot also writes back `?symbol=`.
 */
function useTicketSymbol(
  kind: AccountKind,
  { initialSymbol, onBaseSymbolChange }: TradePageProperties,
): readonly [string | undefined, (nextSymbol: string | undefined) => void] {
  const [symbols, setSymbols] = useState<TicketSymbols>(() => {
    const defaults = {
      base: DEFAULT_BASE_SYMBOL,
      derivatives: DEFAULT_DERIVATIVES_SYMBOL,
    };
    return initialSymbol ? { ...defaults, [accountKindForSymbol(initialSymbol)]: initialSymbol } : defaults;
  });
  useEffect(() => {
    if (!initialSymbol) return;
    const slot = accountKindForSymbol(initialSymbol);
    setSymbols((previous) => (previous[slot] === initialSymbol ? previous : { ...previous, [slot]: initialSymbol }));
  }, [initialSymbol]);
  const setSymbol = useCallback(
    (nextSymbol: string | undefined) => {
      setSymbols((previous) => ({ ...previous, [kind]: nextSymbol }));
      if (kind === "base" && nextSymbol !== undefined) onBaseSymbolChange?.(nextSymbol);
    },
    [kind, onBaseSymbolChange],
  );
  return [symbols[kind], setSymbol];
}

/** The selected account and the ticket symbol; an unset symbol falls back to one the account can trade. */
function useTradeSelection(kind: AccountKind, properties: TradePageProperties) {
  const selection = useAccountSelection(kind);
  const { selectPeriod: selectAccount } = selection;
  const [chosenSymbol, setSymbol] = useTicketSymbol(kind, properties);
  const seasonMarket = seasonInternationalMarket(selection.selectedSeason);
  const defaultSymbol = seasonMarket ? seasonDefaultSymbol(seasonMarket) : DEFAULT_INTERNATIONAL_SYMBOL;
  const selectPeriod = useCallback(
    (accountId: string) => {
      if (kind === "international") setSymbol(undefined);
      selectAccount(accountId);
    },
    [kind, selectAccount, setSymbol],
  );
  return { ...selection, selectPeriod, symbol: chosenSymbol ?? defaultSymbol, setSymbol };
}

function MissingAccountView({
  kind,
  onKindChange,
  kindAccounts,
  seasonNamesById,
  onSelectPeriod,
  isLoading,
}: {
  readonly kind: AccountKind;
  readonly onKindChange: (nextKind: AccountKind) => void;
  readonly kindAccounts: readonly AccountSummary[];
  readonly seasonNamesById: ReadonlyMap<string, string>;
  readonly onSelectPeriod: (accountId: string) => void;
  readonly isLoading: boolean;
}) {
  if (kind === "international" && !isLoading) {
    return (
      <main className="flex flex-col gap-3 p-3">
        <AccountToolbar
          kind={kind}
          onKindChange={onKindChange}
          kindAccounts={kindAccounts}
          selectedAccount={undefined}
          seasonNamesById={seasonNamesById}
          onSelectPeriod={onSelectPeriod}
          onResetSuccess={onSelectPeriod}
        />
        <OpenInternationalCard />
      </main>
    );
  }
  return (
    <main className="p-4 text-sm text-muted-foreground">
      {isLoading ? "Đang tải tài khoản…" : "Không có tài khoản giao dịch."}
    </main>
  );
}

export function TradePage(properties: TradePageProperties) {
  const { me } = useMe();
  useOrderEvents(me?.id);
  const [kind, setKind] = useState<AccountKind>(() => accountKindForSymbol(properties.initialSymbol));
  useEffect(() => {
    if (properties.initialSymbol) setKind(accountKindForSymbol(properties.initialSymbol));
  }, [properties.initialSymbol]);
  const { accountsQuery, kindAccounts, selectedAccount, selectedSeason, seasonNamesById, selectPeriod, symbol, setSymbol } =
    useTradeSelection(kind, properties);
  const detailQuery = useAccountDetail(selectedAccount?.id);
  const infoQuery = useTradingInfo(selectedAccount ? symbol : undefined);

  if (!selectedAccount) {
    return (
      <MissingAccountView
        kind={kind}
        onKindChange={setKind}
        kindAccounts={kindAccounts}
        seasonNamesById={seasonNamesById}
        onSelectPeriod={selectPeriod}
        isLoading={accountsQuery.isLoading}
      />
    );
  }

  return (
    <InitialSideContext.Provider value={properties.initialSide ?? "buy"}>
    <main className="flex flex-col gap-3 p-3">
      <AccountToolbar
        kind={kind}
        onKindChange={setKind}
        kindAccounts={kindAccounts}
        selectedAccount={selectedAccount}
        seasonNamesById={seasonNamesById}
        onSelectPeriod={selectPeriod}
        onResetSuccess={selectPeriod}
      />
      <TradeWorkspace
        kind={kind}
        symbol={symbol}
        onSymbolChange={setSymbol}
        selectedAccount={selectedAccount}
        selectedSeason={selectedSeason}
        detail={detailQuery.data}
        info={infoQuery.data}
        infoError={infoQuery.error}
      />
    </main>
    </InitialSideContext.Provider>
  );
}
