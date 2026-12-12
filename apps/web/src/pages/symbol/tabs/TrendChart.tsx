import { formatBillions, formatPercent } from "../../../fundamentals/format";

export interface TrendPoint {
  readonly label: string;
  readonly revenue: number | null;
  readonly netProfit: number | null;
}

const WIDTH = 600;
const HEIGHT = 180;
const PAD = 8;
const BAR_SHARE = 0.35;
const HALF = 2;

/** Net margin = net profit / revenue; undefined when either is missing or revenue is 0 (the line skips the period). */
export function netMargin(point: Pick<TrendPoint, "revenue" | "netProfit">): number | undefined {
  if (point.revenue === null || point.netProfit === null || point.revenue === 0) return undefined;
  return point.netProfit / point.revenue;
}

function summary(points: readonly TrendPoint[]): string {
  const last = points.at(-1);
  if (last === undefined) return "Chưa có dữ liệu";
  const margin = netMargin(last);
  return `Doanh thu và lợi nhuận ${String(points.length)} kỳ; kỳ ${last.label}: doanh thu ${formatBillions(last.revenue)} tỷ, lợi nhuận ${formatBillions(last.netProfit)} tỷ, biên lợi nhuận ròng ${margin === undefined ? "—" : formatPercent(margin)}`;
}

function marginPath(points: readonly TrendPoint[], slot: number): string {
  const margins = points.map(netMargin);
  const present = margins.filter((margin) => margin !== undefined);
  const top = Math.max(...present.map(Math.abs), Number.EPSILON);
  return margins
    .map((margin, index) => (margin === undefined ? null : { x: index * slot + slot / HALF, y: HEIGHT / HALF - (margin / top) * (HEIGHT / HALF - PAD) }))
    .filter((point) => point !== null)
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(" ");
}

interface BarScale {
  readonly zero: number;
  readonly height: (value: number | null) => number;
  readonly top: (value: number | null) => number;
}

/** Bars share one value scale; a loss hangs below the zero line instead of being clipped to it. */
function barScale(points: readonly TrendPoint[]): BarScale {
  const values = points.flatMap((point) => [point.revenue ?? 0, point.netProfit ?? 0]);
  const highest = Math.max(0, ...values);
  const lowest = Math.min(0, ...values);
  const range = Math.max(1, highest - lowest);
  const plot = HEIGHT - PAD - PAD;
  const zero = PAD + (highest / range) * plot;
  const height = (value: number | null) => (Math.abs(value ?? 0) / range) * plot;
  return { zero, height, top: (value) => ((value ?? 0) < 0 ? zero : zero - height(value)) };
}

/** F-25 combo chart: revenue and net profit bars (oldest left), net margin line on its own scale. */
export function TrendChart({ points }: { readonly points: readonly TrendPoint[] }) {
  const slot = WIDTH / Math.max(1, points.length);
  const barWidth = slot * BAR_SHARE;
  const bars = barScale(points);
  const path = marginPath(points, slot);
  return (
    <svg role="img" aria-label={summary(points)} viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`} className="h-44 w-full" preserveAspectRatio="none">
      <line data-zero x1={0} x2={WIDTH} y1={bars.zero} y2={bars.zero} className="stroke-border" />
      {points.map((point, index) => (
        <g key={point.label}>
          <rect data-series="revenue" x={index * slot + slot / HALF - barWidth} y={bars.top(point.revenue)} width={barWidth} height={bars.height(point.revenue)} className="fill-primary/60" />
          <rect data-series="profit" x={index * slot + slot / HALF} y={bars.top(point.netProfit)} width={barWidth} height={bars.height(point.netProfit)} className={(point.netProfit ?? 0) < 0 ? "fill-down" : "fill-up"} />
        </g>
      ))}
      {path && <path data-series="margin" d={path} className="fill-none stroke-warn" strokeWidth={2} />}
    </svg>
  );
}
