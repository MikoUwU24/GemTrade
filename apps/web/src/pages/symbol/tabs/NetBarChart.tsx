import type { ForeignDaily } from "@gemtrade/contracts";
import { formatVndCompact } from "../../../foreign/format-vnd-compact";
import { formatDayMonth } from "../../../lib/vn-time";

const WIDTH = 600;
const HEIGHT = 160;
const GAP = 2;
const HALF = 2;

function summary(days: readonly ForeignDaily[]): string {
  const buying = days.filter((day) => day.netValue > 0).length;
  const selling = days.filter((day) => day.netValue < 0).length;
  const total = days.reduce((sum, day) => sum + day.netValue, 0);
  return `Giá trị ròng khối ngoại ${String(days.length)} phiên: ${String(buying)} phiên mua ròng, ${String(selling)} phiên bán ròng, tổng ${formatVndCompact(total)}`;
}

/** Net foreign value per session, oldest on the left; bars above the axis are net buying (F-23). */
export function NetBarChart({ days }: { readonly days: readonly ForeignDaily[] }) {
  const ordered = days.toReversed();
  const peak = Math.max(1, ...ordered.map((day) => Math.abs(day.netValue)));
  const slot = WIDTH / Math.max(1, ordered.length);
  const middle = HEIGHT / HALF;
  return (
    <svg role="img" aria-label={summary(days)} viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`} className="h-40 w-full" preserveAspectRatio="none">
      <line x1={0} x2={WIDTH} y1={middle} y2={middle} className="stroke-border" />
      {ordered.map((day, index) => {
        const height = (Math.abs(day.netValue) / peak) * middle;
        return (
          <rect
            key={day.date}
            x={index * slot + GAP / HALF}
            y={day.netValue >= 0 ? middle - height : middle}
            width={Math.max(1, slot - GAP)}
            height={height}
            className={day.netValue >= 0 ? "fill-up" : "fill-down"}
          >
            <title>{`${formatDayMonth(day.date)}: ${formatVndCompact(day.netValue)}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
