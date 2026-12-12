import type { TimeSalesRow } from "@gemtrade/contracts";
import { useMemo, useState } from "react";
import { messageForError } from "../../../auth/error-messages";
import { SegmentedTabs } from "../../../components/SegmentedTabs";
import { useTimeSales } from "../../../foreign/foreign-api";
import { createPriceFormatter, formatNumber } from "../../../lib/format-number";
import { formatVnTime } from "../../../lib/vn-time";
import { priceColor, priceColorClass, type PriceLimits } from "../../board/price-color";

type Session = "current" | "previous";
const SESSION_OPTIONS = [
  { value: "current", label: "Hôm nay" },
  { value: "previous", label: "Phiên trước" },
] as const satisfies readonly { readonly value: Session; readonly label: string }[];
const SIDE_LABELS: Readonly<Record<TimeSalesRow["side"], string>> = { B: "M", S: "B", U: "—" };
const SIDE_CLASSES: Readonly<Record<TimeSalesRow["side"], string>> = { B: "text-buy", S: "text-sell", U: "text-muted-foreground" };
const DECIMAL_BASE = 10;

interface TimeSalesTabProperties {
  readonly symbol: string;
  readonly priceScale: number;
  /** Reference, ceiling and floor of the current session for F-02 price colours; omitted shows plain prices. */
  readonly limits?: PriceLimits;
}

/** F-23 time and sales (R7, BR-126, BR-127): newest first; side is the source's aggressor flag. */
export function TimeSalesTab({ symbol, priceScale, limits }: TimeSalesTabProperties) {
  const [session, setSession] = useState<Session>("current");
  const tape = useTimeSales(symbol, session);
  const formatPrice = useMemo(() => createPriceFormatter(priceScale), [priceScale]);
  const rows = tape.data?.rows ?? [];
  // Ref, ceiling and floor are today's; the previous session's tape is not coloured against them.
  const colourLimits = session === "current" ? limits : undefined;
  return (
    <div className="flex flex-col">
      <SegmentedTabs label="Phiên khớp lệnh" options={SESSION_OPTIONS} value={session} onChange={setSession} />
      {tape.error && <p role="alert" className="p-3 text-sm text-destructive">{messageForError(tape.error)}</p>}
      {tape.isSuccess && rows.length === 0 && <p className="p-3 text-sm text-muted-foreground">Chưa có lệnh khớp.</p>}
      {rows.length > 0 && (
        <div className="max-h-96 overflow-y-auto">
          <table className="w-full text-right text-sm">
            <thead className="sticky top-0 bg-panel text-xs text-muted-foreground">
              <tr><th className="px-2 py-1 text-left">Giờ</th><th className="px-2 py-1">Giá</th><th className="px-2 py-1">KL</th><th className="px-2 py-1">M/B</th></tr>
            </thead>
            <tbody className="figures">
              {rows.map((row, index) => (
                // Identical trades (same ms, price, volume) are legitimate and the tape has no trade id, so the position is part of the key.
                <tr key={`${String(row.ts)}-${String(index)}`} className="border-t">
                  <td className="px-2 py-1 text-left">{formatVnTime(row.ts)}</td>
                  <td className={`px-2 py-1 ${colourLimits ? priceColorClass(priceColor(row.price, colourLimits)) : ""}`}>{formatPrice(row.price / DECIMAL_BASE ** priceScale)}</td>
                  <td className="px-2 py-1">{formatNumber(row.volume)}</td>
                  <td className={`px-2 py-1 font-semibold ${SIDE_CLASSES[row.side]}`}>{SIDE_LABELS[row.side]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">Mua/bán chủ động theo cờ của nguồn</p>
    </div>
  );
}
