import type { BacktestEquityPoint, BacktestExitReason, BacktestMetrics } from "@gemtrade/contracts";

const NORMALIZE_BASE = 100;
const PERCENT_SCALE = 100;
const DECIMALS = 2;
const NULL_DISPLAY = "—";

const VI_INTEGER_FORMATTER = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });

interface NormalizedSeriesPoint {
  readonly date: string;
  readonly value: number;
}

export interface NormalizedEquitySeries {
  readonly equity: readonly NormalizedSeriesPoint[];
  readonly benchmark: readonly NormalizedSeriesPoint[];
}

interface BacktestMetricCell {
  readonly key: keyof BacktestMetrics;
  readonly label: string;
  readonly value: string;
}

export const EXIT_REASON_LABELS: Readonly<Record<BacktestExitReason, string>> = {
  signal: "Tín hiệu bán",
  take_profit: "Chốt lời",
  stop_loss: "Cắt lỗ",
  max_hold: "Hết thời gian giữ",
  end_of_period: "Cuối kỳ backtest",
};

const WARNING_MESSAGES: Readonly<Record<string, string>> = {
  survivorship_bias:
    "Cảnh báo thiên lệch sống sót (survivorship bias): danh sách mã được lấy theo ảnh chụp hiện tại thay vì danh sách lịch sử tại ngày bắt đầu backtest.",
  universe_truncated:
    "Phạm vi mã vượt quá giới hạn nên hệ thống chỉ giữ lại 100 mã có vốn hóa lớn nhất.",
};

export function describeBacktestWarning(code: string): string {
  return WARNING_MESSAGES[code] ?? code;
}

export function formatSignedPercent(value: number | null): string {
  if (value === null) return NULL_DISPLAY;
  const pct = value * PERCENT_SCALE;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(DECIMALS).replace(".", ",")}%`;
}

function formatUnsignedPercent(value: number | null): string {
  if (value === null) return NULL_DISPLAY;
  const pct = value * PERCENT_SCALE;
  return `${pct.toFixed(DECIMALS).replace(".", ",")}%`;
}

function formatDecimal(value: number | null): string {
  if (value === null) return NULL_DISPLAY;
  return value.toFixed(DECIMALS).replace(".", ",");
}

export function formatVnd(value: number | null): string {
  if (value === null) return NULL_DISPLAY;
  return `${VI_INTEGER_FORMATTER.format(Math.round(value))} ₫`;
}

export function formatSignedVnd(value: number | null): string {
  if (value === null) return NULL_DISPLAY;
  const rounded = Math.round(value);
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${VI_INTEGER_FORMATTER.format(rounded)} ₫`;
}

export function formatViInteger(value: number): string {
  return VI_INTEGER_FORMATTER.format(Math.round(value));
}

export function buildBacktestMetricCells(metrics: BacktestMetrics): readonly BacktestMetricCell[] {
  return [
    { key: "twr", label: "TWR", value: formatSignedPercent(metrics.twr) },
    { key: "maxDrawdown", label: "Max Drawdown", value: formatUnsignedPercent(metrics.maxDrawdown) },
    { key: "volatility", label: "Biến động", value: formatUnsignedPercent(metrics.volatility) },
    { key: "sharpe", label: "Sharpe", value: formatDecimal(metrics.sharpe) },
    { key: "beta", label: "Beta", value: formatDecimal(metrics.beta) },
    { key: "alpha", label: "Alpha", value: formatSignedPercent(metrics.alpha) },
    { key: "winRate", label: "Tỷ lệ thắng", value: formatUnsignedPercent(metrics.winRate) },
    { key: "avgTradePnl", label: "Lãi/lỗ TB mỗi lệnh", value: formatSignedVnd(metrics.avgTradePnl) },
    { key: "tradeCount", label: "Số lệnh", value: formatViInteger(metrics.tradeCount) },
  ];
}

/** Normalizes both equity and benchmark curves to start at 100 on their first common positive date. */
export function normalizeEquitySeries(points: readonly BacktestEquityPoint[]): NormalizedEquitySeries {
  const firstCommon = points.find((point) => point.equity > 0 && point.benchmark !== null && point.benchmark > 0);
  const firstEquity = firstCommon?.equity ?? points.find((point) => point.equity > 0)?.equity;
  const firstBenchmark = firstCommon?.benchmark ?? null;

  const equity: NormalizedSeriesPoint[] =
    firstEquity === undefined
      ? []
      : points.map((point) => ({
          date: point.date,
          value: (point.equity / firstEquity) * NORMALIZE_BASE,
        }));

  const benchmark: NormalizedSeriesPoint[] =
    firstBenchmark === null
      ? []
      : points
          .filter((point): point is BacktestEquityPoint & { readonly benchmark: number } => point.benchmark !== null)
          .map((point) => ({
            date: point.date,
            value: (point.benchmark / firstBenchmark) * NORMALIZE_BASE,
          }));

  return { equity, benchmark };
}
