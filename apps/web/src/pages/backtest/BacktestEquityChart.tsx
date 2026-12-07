import type { BacktestEquityPoint, BenchmarkSymbol } from "@gemtrade/contracts";
import { ColorType, createChart, LineSeries, type IChartApi, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useMemo, useRef } from "react";
import { readChartPalette } from "../../chart/chart-palette";
import { useTheme } from "../../theme/theme-context";
import { BENCHMARK_LABELS } from "./backtest-form";
import { normalizeEquitySeries, type NormalizedEquitySeries } from "./backtest-result";

const CHART_HEIGHT_PX = 280;
const EQUITY_COLOR = "#2457d6";
const BENCHMARK_COLOR = "#d97706";
const MS_PER_SECOND = 1000;

interface BacktestEquityChartProperties {
  readonly equity: readonly BacktestEquityPoint[];
  readonly benchmark: BenchmarkSymbol;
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

function mountEquityChart(container: HTMLElement, normalized: NormalizedEquitySeries): IChartApi {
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

  const equitySeries = chart.addSeries(LineSeries, {
    color: EQUITY_COLOR,
    lineWidth: 2,
    priceLineVisible: false,
  });
  const benchmarkSeries = chart.addSeries(LineSeries, {
    color: BENCHMARK_COLOR,
    lineWidth: 2,
    priceLineVisible: false,
  });

  equitySeries.setData(normalized.equity.map((point) => ({ time: toChartTimestamp(point.date), value: point.value })));
  benchmarkSeries.setData(
    normalized.benchmark.map((point) => ({ time: toChartTimestamp(point.date), value: point.value })),
  );
  chart.timeScale().fitContent();
  return chart;
}

export function BacktestEquityChart({ equity, benchmark }: BacktestEquityChartProperties) {
  const containerReference = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const normalized = useMemo(() => normalizeEquitySeries(equity), [equity]);

  useEffect(() => {
    const container = containerReference.current;
    if (!container || normalized.equity.length === 0 || !hasCanvasContext(container)) return;
    const chart = mountEquityChart(container, normalized);
    return () => {
      chart.remove();
    };
  }, [normalized, theme]);

  return (
    <section aria-label="Biểu đồ tài sản so với chỉ số" className="space-y-2 rounded-md border bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Đường cong tài sản (quy chuẩn = 100)</h2>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: EQUITY_COLOR }} />
            Chiến lược
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: BENCHMARK_COLOR }} />
            {BENCHMARK_LABELS[benchmark]}
          </span>
        </div>
      </div>

      {normalized.equity.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center rounded border border-dashed text-sm text-muted-foreground">
          Không có dữ liệu đường cong tài sản.
        </div>
      ) : (
        <div ref={containerReference} className="h-[280px] w-full" data-testid="backtest-equity-chart" />
      )}
    </section>
  );
}
