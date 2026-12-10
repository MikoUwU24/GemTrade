import type { BaseAccountDetail, Position } from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { formatNumber } from "../lib/format-number";
import { priceColor, priceColorClass } from "../pages/board/price-color";
import { useQuote } from "../realtime/use-quote";
import { ConditionalOrderForm } from "./ConditionalOrderForm";
import { pendingLabel, valuePosition } from "./portfolio";

export interface PortfolioProperties {
  readonly account: BaseAccountDetail;
  /** Shows the "Đặt cắt lỗ / chốt lời" row action when the account can place orders. */
  readonly canTrade?: boolean;
}

const PERCENT_DECIMALS = 2;

function formatSignedPnl(pnl: number | null, pct: number | null): string {
  if (pnl === null) return "—";
  const sign = pnl >= 0 ? "+" : "";
  const pctText =
    pct === null ? "" : ` (${sign}${pct.toFixed(PERCENT_DECIMALS).replace(".", ",")}%)`;
  return `${sign}${formatNumber(pnl)}${pctText}`;
}

function formatDayMonth(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  return `${day}/${month}`;
}

function ProtectButton({ symbol, onProtect }: { readonly symbol: string; readonly onProtect: (symbol: string) => void }) {
  const handleProtect = useCallback(() => onProtect(symbol), [onProtect, symbol]);
  return (
    <button
      type="button"
      onClick={handleProtect}
      aria-label={`Đặt cắt lỗ / chốt lời ${symbol}`}
      className="self-start whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] hover:bg-muted"
    >
      Cắt lỗ / chốt lời
    </button>
  );
}

// The action sits under the symbol so "Lãi/lỗ tạm tính" stays the row's last cell.
function SymbolCell({
  position,
  frozen,
  onProtect,
}: {
  readonly position: Position;
  readonly frozen: boolean;
  readonly onProtect: ((symbol: string) => void) | undefined;
}) {
  return (
    <td className="py-2 pr-2">
      <div className="flex flex-col gap-0.5">
        <span className="font-medium">{position.symbol}</span>
        {frozen && (
          <span className="text-[11px] text-warn">
            Hủy niêm yết — đóng băng. Mã đã hủy niêm yết: vị thế bị đóng băng tại giá đóng cửa cuối cùng.
          </span>
        )}
        {position.kind === "cw" && position.lastTradingDate && (
          <span className="text-[11px] text-muted-foreground">GD cuối {formatDayMonth(position.lastTradingDate)}</span>
        )}
        {onProtect && <ProtectButton symbol={position.symbol} onProtect={onProtect} />}
      </div>
    </td>
  );
}

function PositionRow({
  position,
  onProtect,
}: {
  readonly position: Position;
  readonly onProtect: ((symbol: string) => void) | undefined;
}) {

  const quote = useQuote(position.symbol);
  const valuation = valuePosition({ position, quote });
  const priceClass =
    valuation.marketPrice !== null && quote
      ? priceColorClass(priceColor(valuation.marketPrice, quote))
      : "";
  const pnlClass =
    valuation.unrealizedPnl === null
      ? ""
      : valuation.unrealizedPnl >= 0
        ? "text-up"
        : "text-down";

  return (
    <tr className="border-t">
      <SymbolCell position={position} frozen={valuation.frozen} onProtect={onProtect} />
      <td className="py-2 pr-2 text-right">{formatNumber(position.available)}</td>
      <td className="py-2 pr-2 text-right">{formatNumber(position.held)}</td>
      <td className="py-2 pr-2 text-right">
        {position.pending > 0 ? pendingLabel(position.pendingLots) : "0"}
      </td>
      <td className="py-2 pr-2 text-right">{formatNumber(position.avgCost)}</td>
      <td className={`py-2 pr-2 text-right ${priceClass}`}>
        {valuation.marketPrice === null ? "—" : formatNumber(valuation.marketPrice)}
      </td>
      <td className="py-2 pr-2 text-right">
        {valuation.marketValue === null ? "—" : formatNumber(valuation.marketValue)}
      </td>
      <td className={`py-2 text-right font-medium ${pnlClass}`}>
        {formatSignedPnl(valuation.unrealizedPnl, valuation.unrealizedPct)}
      </td>
    </tr>
  );
}

function PositionsTable({
  positions,
  onProtect,
}: {
  readonly positions: readonly Position[];
  readonly onProtect: ((symbol: string) => void) | undefined;
}) {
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
            <th className="py-1.5 pr-2 text-right">Giá trị</th>
            <th className="py-1.5 text-right">Lãi/lỗ tạm tính</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((position) => (
            <PositionRow key={position.symbol} position={position} onProtect={onProtect} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** BR-135: a conditional sell may cover shares owned now or still settling (T+2). */
function protectedQuantity(position: Position): number {
  return position.available + position.pending;
}

export function Portfolio({ account, canTrade = false }: PortfolioProperties) {
  const [protecting, setProtecting] = useState<string | null>(null);
  const close = useCallback(() => setProtecting(null), []);
  const onProtect = canTrade ? setProtecting : undefined;
  const protectedPosition = account.positions.find((position) => position.symbol === protecting);
  return (
    <section className="panel p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Danh mục</h2>
        <div className="flex gap-4 text-xs">
          <span>
            Tiền khả dụng: <strong>{formatNumber(account.cash.available)} đ</strong>
          </span>
          <span>
            Tiền phong tỏa: <strong>{formatNumber(account.cash.held)} đ</strong>
          </span>
        </div>
      </div>
      {account.positions.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">Chưa có vị thế.</p>
      ) : (
        <PositionsTable positions={account.positions} onProtect={onProtect} />
      )}
      {protecting !== null && protectedPosition && (
        <div className="mt-3">
          <ConditionalOrderForm
            key={protecting}
            accountId={account.id}
            symbol={protecting}
            defaultQuantity={protectedQuantity(protectedPosition)}
            onDone={close}
          />
        </div>
      )}
    </section>
  );
}
