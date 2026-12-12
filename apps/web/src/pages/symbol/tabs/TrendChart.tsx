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

/** F-25 combo chart: revenue and net profit bars (oldest left), net margin line on its own scale. */
export function TrendChart({ points }: { readonly points: readonly TrendPoint[] }) {
  const peak = Math.max(1, ...points.flatMap((point) => [Math.abs(point.revenue ?? 0), Math.abs(point.netProfit ?? 0)]));
  const slot = WIDTH / Math.max(1, points.length);
  const barWidth = slot * BAR_SHARE;
  const baseline = HEIGHT - PAD;
  const scale = (value: number | null) => (Math.max(0, value ?? 0) / peak) * (baseline - PAD);
  const path = marginPath(points, slot);
  return (
    <svg role="img" aria-label={summary(points)} viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`} className="h-44 w-full" preserveAspectRatio="none">
      <line x1={0} x2={WIDTH} y1={baseline} y2={baseline} className="stroke-border" />
      {points.map((point, index) => (
        <g key={point.label}>
          <rect data-series="revenue" x={index * slot + slot / HALF - barWidth} y={baseline - scale(point.revenue)} width={barWidth} height={scale(point.revenue)} className="fill-primary/60" />
          <rect data-series="profit" x={index * slot + slot / HALF} y={baseline - scale(point.netProfit)} width={barWidth} height={scale(point.netProfit)} className="fill-up" />
        </g>
      ))}
      {path && <path data-series="margin" d={path} className="fill-none stroke-warn" strokeWidth={2} />}
    </svg>
  );
}
