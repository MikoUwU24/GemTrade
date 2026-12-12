import type { ForeignFlow, ForeignTopResponse } from "@gemtrade/contracts";
import { useForeignTop } from "../../foreign/foreign-api";
import { formatVndCompact } from "../../foreign/format-vnd-compact";
import { formatDayMonth } from "../../lib/vn-time";

export function sourceLabel(top: Pick<ForeignTopResponse, "source" | "asOf">): string {
  if (top.source === "intraday" || top.asOf === null) return "trong phiên";
  return `phiên ${formatDayMonth(top.asOf)}`;
}

function SideList({ title, flows, colorClass }: { readonly title: string; readonly flows: readonly ForeignFlow[]; readonly colorClass: string }) {
  return (
    <div className="min-w-0 flex-1">
      <h3 className="px-3 py-1 text-xs font-semibold text-muted-foreground">{title}</h3>
      {flows.length === 0 ? (
        <p className="px-3 py-1 text-sm text-muted-foreground">—</p>
      ) : (
        <ol aria-label={title} className="text-sm">
          {flows.map((flow) => (
            <li key={flow.symbol} className="flex justify-between px-3 py-1">
              <a href={`/symbol/${encodeURIComponent(flow.symbol)}`} className="ticker hover:underline">{flow.symbol}</a>
              <span className={`figures ${colorClass}`}>{formatVndCompact(flow.netValue)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** F-23 /market block: top 10 net buy and net sell by foreign investors, today or the latest daily session. */
export function ForeignTopBlock() {
  const top = useForeignTop();
  return (
    <section aria-labelledby="foreign-top" className="panel min-w-0 self-start">
      <h2 id="foreign-top" className="border-b px-3 py-2 font-semibold">
        Khối ngoại mua/bán ròng {top.data && <span className="text-sm font-normal text-muted-foreground">({sourceLabel(top.data)})</span>}
      </h2>
      {top.error && <p role="status" className="p-3 text-sm text-destructive">Không tải được dữ liệu khối ngoại.</p>}
      {top.data && (
        <div className="flex divide-x">
          <SideList title="Mua ròng" flows={top.data.buy} colorClass="text-up" />
          <SideList title="Bán ròng" flows={top.data.sell} colorClass="text-down" />
        </div>
      )}
    </section>
  );
}
