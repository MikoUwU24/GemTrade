import type { DerivativesAccountDetail, FuturesRuleParams } from "@gemtrade/contracts";
import { closingSide, type MarginRiskLevel } from "@gemtrade/trading-core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createScaledPriceFormatter, formatNumber } from "../lib/format-number";
import type { MarketStore } from "../realtime/market-store";
import { useRealtime } from "../realtime/RealtimeProvider";
import { quoteChannelFor, useQuote } from "../realtime/use-quote";
import { ConditionalOrderForm } from "./ConditionalOrderForm";
import {
  buildDerivativesView,
  DEFAULT_VN30F_CONTRACT,
  DEFAULT_VN30F_RULES,
  type ContractSpec,
  type DerivativesRow,
  type DerivativesSummary,
} from "./derivatives-view";
import { ProtectButton } from "./ProtectButton";

const MINUS_SIGN = "\u2212";
const BPS_PER_PERCENT = 100;
const ONE_DECIMAL_FORMAT = new Intl.NumberFormat("vi-VN", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const RISK_BADGE_CLASSES: Readonly<Record<MarginRiskLevel, string>> = {
  ok: "border-up/40 bg-up/10 text-up",
  warn: "border-warn/50 bg-warn/15 text-warn",
  liquidate: "border-down/50 bg-down/15 text-down",
  insolvent: "border-down/50 bg-down/15 text-down",
};

export interface DerivativesPanelProperties {
  readonly account: DerivativesAccountDetail;
  /** Shows the "Đặt cắt lỗ / chốt lời" row action when the account can place orders. */
  readonly canTrade?: boolean;
  readonly rules?: FuturesRuleParams;
  readonly contracts?: ReadonlyMap<string, ContractSpec>;
}

function formatVnd(amount: number): string {
  if (amount < 0) return `${MINUS_SIGN}${formatNumber(Math.abs(amount))} đ`;
  return `${formatNumber(amount)} đ`;
}

function formatSignedVnd(amount: number): string {
  if (amount > 0) return `+${formatNumber(amount)}`;
  if (amount < 0) return `${MINUS_SIGN}${formatNumber(Math.abs(amount))}`;
  return "0";
}

function formatNetQuantity(netQuantity: number): string {
  if (netQuantity > 0) return `+${formatNumber(netQuantity)} (Long)`;
  if (netQuantity < 0) return `${MINUS_SIGN}${formatNumber(Math.abs(netQuantity))} (Short)`;
  return "0";
}

function formatBasis(basis: number | null): string {
  if (basis === null) return "—";
  if (basis < 0) return `${MINUS_SIGN}${ONE_DECIMAL_FORMAT.format(Math.abs(basis))}`;
  return ONE_DECIMAL_FORMAT.format(basis);
}

function formatUtilization(utilizationBps: number | null): string {
  if (utilizationBps === null) return "—";
  return `${ONE_DECIMAL_FORMAT.format(utilizationBps / BPS_PER_PERCENT)}%`;
}

function readMarks(store: MarketStore, symbols: readonly string[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (const symbol of symbols) {
    const px = store.getQuote(symbol)?.px;
    if (px !== undefined && px > 0) map.set(symbol, px);
  }
  return map;
}

function useLiveMarks(symbols: readonly string[]): ReadonlyMap<string, number> {
  const { client, store } = useRealtime();
  const key = symbols.join(",");
  const stableSymbols = useMemo(() => (key === "" ? [] : key.split(",")), [key]);

  useEffect(() => {
    if (!client || stableSymbols.length === 0) return;
    return client.subscribe(stableSymbols.map((symbol) => quoteChannelFor(symbol)));
  }, [client, stableSymbols]);

  const [marks, setMarks] = useState<ReadonlyMap<string, number>>(() =>
    readMarks(store, stableSymbols),
  );

  useEffect(() => {
    setMarks(readMarks(store, stableSymbols));
    if (stableSymbols.length === 0) return;
    const refresh = () => setMarks(readMarks(store, stableSymbols));
    const unsubs = stableSymbols.map((symbol) => store.subscribe(symbol, refresh));
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [store, stableSymbols]);

  return marks;
}

function SummaryGrid({ summary }: { readonly summary: DerivativesSummary }) {
  const badgeClass = RISK_BADGE_CLASSES[summary.level];
  return (
    <div className="mb-3 grid grid-cols-2 gap-3 rounded-md bg-muted/30 p-3 text-xs sm:grid-cols-4">
      <div className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">Tài sản ròng</span>
        <strong className="text-sm">{formatVnd(summary.netAsset)}</strong>
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">Ký quỹ đang dùng</span>
        <strong className="text-sm">{formatVnd(summary.marginInUse)}</strong>
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">Ký quỹ khả dụng</span>
        <strong className="text-sm">{formatVnd(summary.marginAvailable)}</strong>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground">Tỷ lệ sử dụng ký quỹ</span>
        <div>
          <span
            data-testid="margin-utilization-badge"
            data-risk-level={summary.level}
            className={`inline-block rounded border px-2 py-0.5 text-xs font-semibold ${badgeClass}`}
          >
            {formatUtilization(summary.utilizationBps)}
          </span>
        </div>
      </div>
    </div>
  );
}

function PositionRow({
  row,
  onProtect,
}: {
  readonly row: DerivativesRow;
  readonly onProtect: ((symbol: string) => void) | undefined;
}) {
  const formatPrice = useMemo(() => createScaledPriceFormatter(row.priceScale), [row.priceScale]);
  const pnlClass =
    row.unrealizedPnl > 0
      ? "text-up"
      : row.unrealizedPnl < 0
        ? "text-down"
        : "";
  const canProtect = onProtect !== undefined && closingSide(row.netQuantity) !== null;

  return (
    <tr className="border-t">
      <td className="py-2 pr-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{row.symbol}</span>
          {canProtect && <ProtectButton symbol={row.symbol} onProtect={onProtect} />}
        </div>
      </td>
      <td className="py-2 pr-2 text-right">{formatNetQuantity(row.netQuantity)}</td>
      <td className="py-2 pr-2 text-right">{formatPrice(row.avgPrice)}</td>
      <td className="py-2 pr-2 text-right">
        {row.lastSettlePrice === null ? "—" : formatPrice(row.lastSettlePrice)}
      </td>
      <td className="py-2 pr-2 text-right">
        {row.markPrice === null ? "—" : formatPrice(row.markPrice)}
      </td>
      <td className="py-2 pr-2 text-right">{formatBasis(row.basis)}</td>
      <td className={`py-2 text-right font-medium ${pnlClass}`}>
        {formatSignedVnd(row.unrealizedPnl)}
      </td>
    </tr>
  );
}

function PositionsTable({
  rows,
  onProtect,
}: {
  readonly rows: readonly DerivativesRow[];
  readonly onProtect: ((symbol: string) => void) | undefined;
}) {
  if (rows.length === 0) {
    return <p className="py-4 text-center text-xs text-muted-foreground">Chưa có vị thế</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1.5 pr-2">Mã</th>
            <th className="py-1.5 pr-2 text-right">KL ròng</th>
            <th className="py-1.5 pr-2 text-right">Giá vốn</th>
            <th className="py-1.5 pr-2 text-right">Giá TT hôm qua</th>
            <th className="py-1.5 pr-2 text-right">Giá hiện tại</th>
            <th className="py-1.5 pr-2 text-right">Basis</th>
            <th className="py-1.5 text-right">Lãi/lỗ</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <PositionRow key={row.symbol} row={row} onProtect={onProtect} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProtectedPositionForm({
  accountId,
  row,
  onDone,
}: {
  readonly accountId: string;
  readonly row: DerivativesRow | undefined;
  readonly onDone: () => void;
}) {
  const side = row ? closingSide(row.netQuantity) : null;
  if (!row || side === null) return null;
  return (
    <div className="mt-3">
      <ConditionalOrderForm
        key={`${row.symbol}-${side}`}
        accountId={accountId}
        symbol={row.symbol}
        side={side}
        defaultQuantity={Math.abs(row.netQuantity)}
        onDone={onDone}
      />
    </div>
  );
}

export function DerivativesPanel({
  account,
  canTrade = false,
  rules = DEFAULT_VN30F_RULES,
  contracts,
}: DerivativesPanelProperties) {
  const [protecting, setProtecting] = useState<string | null>(null);
  const close = useCallback(() => setProtecting(null), []);
  const onProtect = canTrade ? setProtecting : undefined;
  const symbols = useMemo(
    () => account.positions.map((position) => position.symbol),
    [account.positions],
  );
  const liveMarks = useLiveMarks(symbols);
  const vn30Quote = useQuote("VN30");

  const resolvedContracts = useMemo(() => {
    if (contracts) return contracts;
    return new Map(symbols.map((symbol) => [symbol, DEFAULT_VN30F_CONTRACT]));
  }, [contracts, symbols]);

  const view = useMemo(
    () =>
      buildDerivativesView({
        detail: account,
        liveMarks,
        vn30: vn30Quote && vn30Quote.px > 0 ? vn30Quote.px : null,
        rules,
        contracts: resolvedContracts,
      }),
    [account, liveMarks, vn30Quote, rules, resolvedContracts],
  );
  const protectedRow =
    canTrade && protecting !== null ? view.rows.find((row) => row.symbol === protecting) : undefined;

  return (
    <section className="panel p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Danh mục phái sinh</h2>
      </div>
      <SummaryGrid summary={view.summary} />
      <PositionsTable rows={view.rows} onProtect={onProtect} />
      <ProtectedPositionForm accountId={account.id} row={protectedRow} onDone={close} />
    </section>
  );
}
