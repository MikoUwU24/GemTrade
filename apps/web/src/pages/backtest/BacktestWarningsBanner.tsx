import { describeBacktestWarning } from "./backtest-result";

interface BacktestWarningsBannerProperties {
  readonly warnings: readonly string[];
}

export function BacktestWarningsBanner({ warnings }: BacktestWarningsBannerProperties) {
  if (warnings.length === 0) return null;

  return (
    <section
      aria-label="Cảnh báo backtest"
      className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200"
    >
      <p className="font-semibold">Lưu ý về dữ liệu backtest</p>
      <ul className="list-disc space-y-1 pl-4">
        {warnings.map((warning) => (
          <li key={warning}>{describeBacktestWarning(warning)}</li>
        ))}
      </ul>
    </section>
  );
}
