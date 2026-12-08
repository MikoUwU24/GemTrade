import type { BacktestMetrics } from "@gemtrade/contracts";
import { buildBacktestMetricCells } from "./backtest-result";

interface BacktestMetricsGridProperties {
  readonly metrics: BacktestMetrics;
}

export function BacktestMetricsGrid({ metrics }: BacktestMetricsGridProperties) {
  const cells = buildBacktestMetricCells(metrics);

  return (
    <section aria-label="Chỉ số hiệu suất" className="space-y-2">
      <h2 className="text-base font-semibold">Chỉ số hiệu suất</h2>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {cells.map((cell) => (
          <div key={cell.key} data-metric={cell.key} className="rounded-md border bg-panel p-3">
            <dt className="text-xs text-muted-foreground">{cell.label}</dt>
            <dd className="figures mt-1 font-mono text-base font-semibold">{cell.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
