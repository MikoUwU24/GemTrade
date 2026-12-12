import type { ForeignDaily, ForeignFlow } from "@gemtrade/contracts";
import { messageForError } from "../../../auth/error-messages";
import { useForeignHistory } from "../../../foreign/foreign-api";
import { formatVndCompact } from "../../../foreign/format-vnd-compact";
import { formatNumber } from "../../../lib/format-number";
import { formatDayMonth } from "../../../lib/vn-time";
import { NetBarChart } from "./NetBarChart";

type Flow = Omit<ForeignFlow, "ts" | "symbol"> | Omit<ForeignDaily, "date" | "symbol">;

function signClass(value: number): string {
  if (value === 0) return "";
  return value > 0 ? "text-up" : "text-down";
}

function Today({ flow, label }: { readonly flow: Flow; readonly label: string }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
      <dt className="col-span-full text-xs text-muted-foreground">{label}</dt>
      <div><dt className="text-xs text-muted-foreground">Mua</dt><dd className="figures">{formatNumber(flow.buyVolume)} · {formatVndCompact(flow.buyValue)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Bán</dt><dd className="figures">{formatNumber(flow.sellVolume)} · {formatVndCompact(flow.sellValue)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Ròng</dt><dd className={`figures ${signClass(flow.netValue)}`}>{formatNumber(flow.netVolume)} · {formatVndCompact(flow.netValue)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Room còn lại</dt><dd className="figures">{flow.roomRemaining === null ? "—" : formatNumber(flow.roomRemaining)}</dd></div>
    </dl>
  );
}

function DaysTable({ days }: { readonly days: readonly ForeignDaily[] }) {
  return (
    <table className="w-full text-right text-sm">
      <thead className="text-xs text-muted-foreground">
        <tr><th className="px-2 py-1 text-left">Phiên</th><th className="px-2 py-1">KL mua</th><th className="px-2 py-1">KL bán</th><th className="px-2 py-1">GT ròng</th></tr>
      </thead>
      <tbody className="figures">
        {days.map((day) => (
          <tr key={day.date} className="border-t">
            <td className="px-2 py-1 text-left">{formatDayMonth(day.date)}</td>
            <td className="px-2 py-1">{formatNumber(day.buyVolume)}</td>
            <td className="px-2 py-1">{formatNumber(day.sellVolume)}</td>
            <td className={`px-2 py-1 ${signClass(day.netValue)}`}>{formatVndCompact(day.netValue)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** F-23 symbol tab: today's foreign flow and room, 30-session net value chart and table (BR-125). */
export function ForeignTab({ symbol }: { readonly symbol: string }) {
  const history = useForeignHistory(symbol);
  if (history.error) return <p role="alert" className="p-3 text-sm text-destructive">{messageForError(history.error)}</p>;
  if (!history.data) return <p className="p-3 text-sm text-muted-foreground">Đang tải…</p>;
  const { intraday, days } = history.data;
  const latest = days[0];
  return (
    <div className="flex flex-col gap-3 p-3">
      {intraday && <Today flow={intraday} label="Trong phiên" />}
      {!intraday && latest && <Today flow={latest} label={`Phiên ${formatDayMonth(latest.date)}`} />}
      {days.length === 0 ? (
        <p className="text-sm text-muted-foreground">Chưa có dữ liệu khối ngoại cho mã này.</p>
      ) : (
        <>
          <NetBarChart days={days} />
          <DaysTable days={days} />
        </>
      )}
    </div>
  );
}
