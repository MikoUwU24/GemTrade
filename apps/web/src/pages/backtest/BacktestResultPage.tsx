import { BACKTEST_DISCLAIMER } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";

interface BacktestResultPageProperties {
  readonly id: string;
}

export function BacktestResultPage({ id }: BacktestResultPageProperties) {
  return (
    <main className="mx-auto max-w-4xl space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Kết quả backtest</h1>
        <Link to="/backtest" className="text-sm text-primary hover:underline">
          Quay lại danh sách
        </Link>
      </div>
      <p className="text-sm text-muted-foreground">Mã lần chạy: {id}</p>
      <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
        {BACKTEST_DISCLAIMER}
      </p>
    </main>
  );
}
