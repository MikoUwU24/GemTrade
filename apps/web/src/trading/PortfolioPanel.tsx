import type { BaseAccountDetail, Position } from "@gemtrade/contracts";
import { formatNumber } from "../lib/format-number";
import { priceColor, priceColorClass } from "../pages/board/price-color";
import { useQuote } from "../realtime/use-quote";
import { pendingLabel, valuePosition } from "./portfolio";

export interface PortfolioProperties {
  readonly account: BaseAccountDetail;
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

function PositionRow({ position }: { readonly position: Position }) {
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
        ? "text-emerald-600"
        : "text-rose-600";

  return (
    <tr className="border-t">
      <td className="py-2 pr-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{position.symbol}</span>
          {valuation.frozen && (
            <span className="text-[11px] text-amber-600">
              Hủy niêm yết — đóng băng. Mã đã hủy niêm yết: vị thế bị đóng băng tại giá đóng cửa cuối cùng.
            </span>
          )}
          {position.kind === "cw" && position.lastTradingDate && (
            <span className="text-[11px] text-muted-foreground">
              GD cuối {formatDayMonth(position.lastTradingDate)}
            </span>
          )}
        </div>
      </td>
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

export function Portfolio({ account }: PortfolioProperties) {
  return (
    <section className="rounded-lg border p-4">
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
              {account.positions.map((position) => (
                <PositionRow key={position.symbol} position={position} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
