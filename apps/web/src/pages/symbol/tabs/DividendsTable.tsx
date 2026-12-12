import type { DividendsResponse } from "@gemtrade/contracts";
import { formatIsoDate } from "../../../fundamentals/format";
import { formatNumber } from "../../../lib/format-number";

type Dividend = DividendsResponse["items"][number];

function describe(dividend: Dividend): string {
  if (dividend.kind === "cash_dividend") return dividend.cashPerShare === null ? "Tiền mặt" : `Tiền mặt ${formatNumber(dividend.cashPerShare)} đ/cp`;
  if (dividend.ratioNumerator === null || dividend.ratioDenominator === null) return "Cổ phiếu";
  return `Cổ phiếu ${String(dividend.ratioDenominator)}:${String(dividend.ratioNumerator)}`;
}

export function DividendsTable({ items }: { readonly items: DividendsResponse["items"] }) {
  if (items.length === 0) return <p className="p-3 text-sm text-muted-foreground">Chưa có lịch sử cổ tức.</p>;
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-muted-foreground">
        <tr><th className="px-2 py-1">Ngày GDKHQ</th><th className="px-2 py-1">Ngày ĐKCC</th><th className="px-2 py-1">Hình thức</th><th className="px-2 py-1">Ngày thanh toán</th></tr>
      </thead>
      <tbody className="figures">
        {items.map((item) => (
          <tr key={`${item.kind}-${item.exDate}`} className="border-t">
            <td className="px-2 py-1">{formatIsoDate(item.exDate)}</td>
            <td className="px-2 py-1">{item.recordDate === null ? "—" : formatIsoDate(item.recordDate)}</td>
            <td className="px-2 py-1">{describe(item)}</td>
            <td className="px-2 py-1">{item.paymentDate === null ? "—" : formatIsoDate(item.paymentDate)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
