import {
  BENCHMARK_SYMBOLS,
  PERFORMANCE_ACCOUNTS,
  PERFORMANCE_RANGES,
  type BenchmarkSymbol,
  type PerformanceAccount,
  type PerformanceInternational,
  type PerformanceMetrics,
  type PerformanceRange,
  type PerformanceSeason,
  type PerformanceResult,
  type PerformanceSeriesPoint,
} from "@gemtrade/contracts";
import { ColorType, createChart, LineSeries, type IChartApi, type UTCTimestamp } from "lightweight-charts";
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { readChartPalette } from "../../../chart/chart-palette";
import { useTheme } from "../../../theme/theme-context";
import { usePerformance } from "../use-dashboard";
import { InternationalPerformanceSummary } from "./InternationalPerformanceSummary";
import { SeasonPerformanceSummary } from "./SeasonPerformanceSummary";

const PERCENT_SCALE = 100;
const DECIMALS = 2;
const CHART_HEIGHT_PX = 160;
const PORTFOLIO_COLOR = "#2457d6";
const BENCHMARK_COLOR = "#d97706";
const NULL_DISPLAY = "—";
const MS_PER_SECOND = 1000;

const RANGE_LABELS: Readonly<Record<PerformanceRange, string>> = {
  "1w": "1T",
  "1m": "1Th",
  "3m": "3Th",
  "6m": "6Th",
  ytd: "YTD",
  "1y": "1N",
  all: "Tất cả",
};

const ACCOUNT_LABELS: Readonly<Record<PerformanceAccount, string>> = {
  base: "Cơ sở",
  derivatives: "Phái sinh",
  combined: "Tổng hợp",
  international: "Quốc tế",
};

const SP500_LABEL = "S&P 500";

const SEASON_BENCHMARK_LABELS: Readonly<Record<string, string>> = {
  "GSPC.US": SP500_LABEL,
  "GDAXI.DE": "DAX",
  "FTSE.L": "FTSE 100",
  "FCHI.PA": "CAC 40",
  "N225.T": "Nikkei 225",
};

/** International accounts have one fixed benchmark, so the VN index selector is hidden for them. */
function fixedBenchmarkLabel(
  account: PerformanceAccount,
  result: Pick<PerformanceResult, "international" | "season"> | undefined,
): string | undefined {
  if (result?.season) return SEASON_BENCHMARK_LABELS[result.season.benchmarkSymbol] ?? result.season.benchmarkSymbol;
  return account === "international" || result?.international !== undefined ? SP500_LABEL : undefined;
}

function formatPercentMetric(value: number | null): string {
  if (value === null) return NULL_DISPLAY;
  const pct = value * PERCENT_SCALE;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(DECIMALS).replace(".", ",")}%`;
}

function formatDecimalMetric(value: number | null): string {
  if (value === null) return NULL_DISPLAY;
  return value.toFixed(DECIMALS).replace(".", ",");
}

function toChartTimestamp(isoDate: string): UTCTimestamp {
  return Math.floor(Date.parse(`${isoDate}T00:00:00Z`) / MS_PER_SECOND) as UTCTimestamp;
}

function hasCanvasContext(container: HTMLElement): boolean {
  try {
    return container.ownerDocument.createElement("canvas").getContext("2d") !== null;
  } catch {
    return false;
  }
}

function mountPerformanceChart(
  container: HTMLElement,
  series: readonly PerformanceSeriesPoint[],
): IChartApi {
  const palette = readChartPalette(document.documentElement);
  const chart = createChart(container, {
    autoSize: true,
    height: CHART_HEIGHT_PX,
    localization: { locale: "vi-VN" },
    layout: {
      background: { type: ColorType.Solid, color: palette.background },
      textColor: palette.text,
      fontFamily: "'Archivo Variable', system-ui, sans-serif",
    },
    grid: { vertLines: { color: palette.grid }, horzLines: { color: palette.grid } },
    rightPriceScale: { borderColor: palette.grid },
    timeScale: { borderColor: palette.grid },
  });

  const portfolioSeries = chart.addSeries(LineSeries, {
    color: PORTFOLIO_COLOR,
    lineWidth: 2,
    priceLineVisible: false,
  });
  const benchmarkSeries = chart.addSeries(LineSeries, {
    color: BENCHMARK_COLOR,
    lineWidth: 2,
    priceLineVisible: false,
  });

  portfolioSeries.setData(
    series.map((point) => ({ time: toChartTimestamp(point.date), value: point.portfolio })),
  );
  benchmarkSeries.setData(
    series
      .filter((point): point is PerformanceSeriesPoint & { readonly benchmark: number } => point.benchmark !== null)
      .map((point) => ({ time: toChartTimestamp(point.date), value: point.benchmark })),
  );
  chart.timeScale().fitContent();
  return chart;
}

function PerformanceChart({ series }: { readonly series: readonly PerformanceSeriesPoint[] }) {
  const containerReference = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();

  useEffect(() => {
    const container = containerReference.current;
    if (!container || series.length === 0 || !hasCanvasContext(container)) return;
    const chart = mountPerformanceChart(container, series);
    return () => {
      chart.remove();
    };
  }, [series, theme]);

  if (series.length === 0) {
    return (
      <div className="flex h-[160px] items-center justify-center rounded border border-dashed text-xs text-muted-foreground">
        Chưa có dữ liệu hiệu suất trong khoảng thời gian này.
      </div>
    );
  }

  return <div ref={containerReference} className="h-[160px] w-full" data-testid="performance-chart" />;
}

interface MetricCell {
  readonly key: keyof PerformanceMetrics;
  readonly label: string;
  readonly value: string;
}

function buildMetricCells(metrics: PerformanceMetrics): readonly MetricCell[] {
  return [
    { key: "twr", label: "TWR", value: formatPercentMetric(metrics.twr) },
    { key: "maxDrawdown", label: "Max Drawdown", value: formatPercentMetric(metrics.maxDrawdown) },
    { key: "volatility", label: "Biến động", value: formatPercentMetric(metrics.volatility) },
    { key: "sharpe", label: "Sharpe", value: formatDecimalMetric(metrics.sharpe) },
    { key: "beta", label: "Beta", value: formatDecimalMetric(metrics.beta) },
    { key: "alpha", label: "Alpha", value: formatPercentMetric(metrics.alpha) },
  ];
}

function RangeButton({
  item,
  selected,
  onSelect,
}: {
  readonly item: PerformanceRange;
  readonly selected: boolean;
  readonly onSelect: (next: PerformanceRange) => void;
}) {
  const handleClick = useCallback(() => onSelect(item), [item, onSelect]);
  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={selected}
      className={`rounded px-2 py-0.5 text-xs ${
        selected
          ? "bg-primary text-primary-foreground"
          : "bg-secondary text-secondary-foreground hover:bg-accent"
      }`}
    >
      {RANGE_LABELS[item]}
    </button>
  );
}

interface PerformanceControlsProperties {
  readonly range: PerformanceRange;
  readonly benchmark: BenchmarkSymbol;
  readonly account: PerformanceAccount;
  readonly showAccountSelector: boolean;
  readonly fixedBenchmark: string | undefined;
  readonly onRangeChange: (next: PerformanceRange) => void;
  readonly onBenchmarkChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  readonly onAccountChange: (event: ChangeEvent<HTMLSelectElement>) => void;
}

function PerformanceLegend({ benchmarkLabel }: { readonly benchmarkLabel: string }) {
  return (
    <div className="ml-auto flex items-center gap-3 text-[11px] text-muted-foreground">
      <span className="flex items-center gap-1">
        <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: PORTFOLIO_COLOR }} />
        Danh mục
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: BENCHMARK_COLOR }} />
        {benchmarkLabel}
      </span>
    </div>
  );
}

function PerformanceControls({
  range,
  benchmark,
  account,
  showAccountSelector,
  fixedBenchmark,
  onRangeChange,
  onBenchmarkChange,
  onAccountChange,
}: PerformanceControlsProperties) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Khoảng thời gian" className="flex flex-wrap gap-1">
        {PERFORMANCE_RANGES.map((item) => (
          <RangeButton key={item} item={item} selected={range === item} onSelect={onRangeChange} />
        ))}
      </div>
      {fixedBenchmark === undefined && (
        <select aria-label="Chỉ số so sánh" value={benchmark} onChange={onBenchmarkChange} className="rounded border bg-panel px-2 py-0.5 text-xs">
          {BENCHMARK_SYMBOLS.map((symbol) => (
            <option key={symbol} value={symbol}>
              {symbol}
            </option>
          ))}
        </select>
      )}
      {showAccountSelector && (
        <select aria-label="Tài khoản hiệu suất" value={account} onChange={onAccountChange} className="rounded border bg-panel px-2 py-0.5 text-xs">
          {PERFORMANCE_ACCOUNTS.map((accountOption) => (
            <option key={accountOption} value={accountOption}>
              {ACCOUNT_LABELS[accountOption]}
            </option>
          ))}
        </select>
      )}
      <PerformanceLegend benchmarkLabel={fixedBenchmark ?? benchmark} />
    </div>
  );
}

function PerformanceBody({
  isLoading,
  isError,
  series,
  metrics,
  international,
  season,
}: {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly series: readonly PerformanceSeriesPoint[];
  readonly metrics: PerformanceMetrics | undefined;
  readonly international: PerformanceInternational | undefined;
  readonly season: PerformanceSeason | undefined;
}) {
  if (isLoading) return <p className="py-8 text-center text-muted-foreground">Đang tải hiệu suất…</p>;
  if (isError) {
    return (
      <p role="alert" className="py-4 text-center text-destructive">
        Không tải được dữ liệu hiệu suất.
      </p>
    );
  }
  return (
    <>
      <PerformanceChart series={series} />
      {metrics && (
        <dl className="grid grid-cols-3 gap-2 border-t pt-2 sm:grid-cols-6">
          {buildMetricCells(metrics).map((cell) => (
            <div key={cell.key} data-metric={cell.key}>
              <dt className="text-[11px] text-muted-foreground">{cell.label}</dt>
              <dd className="figures font-medium">{cell.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {international && <InternationalPerformanceSummary summary={international} />}
      {season && <SeasonPerformanceSummary season={season} />}
    </>
  );
}

export function PerformanceWidget({ accountId }: { readonly accountId?: string } = {}) {
  const [range, setRange] = useState<PerformanceRange>("1m");
  const [benchmark, setBenchmark] = useState<BenchmarkSymbol>("VNINDEX");
  const [account, setAccount] = useState<PerformanceAccount>("base");

  const handleBenchmarkChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => setBenchmark(event.target.value as BenchmarkSymbol),
    [],
  );
  const handleAccountChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => setAccount(event.target.value as PerformanceAccount),
    [],
  );

  const query = usePerformance(
    accountId === undefined ? { account, range, benchmark } : { account, accountId, range, benchmark },
    true,
  );

  return (
    <div className="flex flex-col gap-2.5 text-xs">
      <PerformanceControls
        range={range}
        benchmark={benchmark}
        account={account}
        showAccountSelector={accountId === undefined}
        fixedBenchmark={fixedBenchmarkLabel(account, query.data)}
        onRangeChange={setRange}
        onBenchmarkChange={handleBenchmarkChange}
        onAccountChange={handleAccountChange}
      />
      <PerformanceBody
        isLoading={query.isLoading}
        isError={query.isError}
        series={query.data?.series ?? []}
        metrics={query.data?.metrics}
        international={query.data?.international}
        season={query.data?.season}
      />
    </div>
  );
}
