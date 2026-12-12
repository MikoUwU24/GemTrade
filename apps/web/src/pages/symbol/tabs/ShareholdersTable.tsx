import type { ShareholdersResponse } from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { formatPercent } from "../../../fundamentals/format";
import { formatNumber } from "../../../lib/format-number";

const TOP_COUNT = 10;

export function ShareholdersTable({ items }: { readonly items: ShareholdersResponse["items"] }) {
  const [showAll, setShowAll] = useState(false);
  const handleToggle = useCallback(() => setShowAll((current) => !current), []);
  if (items.length === 0) return <p className="p-3 text-sm text-muted-foreground">Chưa có dữ liệu cổ đông lớn.</p>;
  const shown = showAll ? items : items.slice(0, TOP_COUNT);
  return (
    <div className="flex flex-col">
      <table className="w-full text-right text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr><th className="px-2 py-1 text-left">Cổ đông</th><th className="px-2 py-1">Số cổ phần</th><th className="px-2 py-1">Tỷ lệ</th></tr>
        </thead>
        <tbody className="figures">
          {shown.map((item) => (
            <tr key={`${item.ownerName}-${item.publicDate}`} className="border-t">
              <th scope="row" className="px-2 py-1 text-left font-normal">{item.ownerName}</th>
              <td className="px-2 py-1">{formatNumber(item.quantity)}</td>
              <td className="px-2 py-1">{formatPercent(item.percentage)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length > TOP_COUNT && (
        <button type="button" onClick={handleToggle} className="self-start px-3 py-1 text-sm font-semibold text-primary">
          {showAll ? "Thu gọn" : `Xem tất cả (${String(items.length)})`}
        </button>
      )}
    </div>
  );
}
