import { BACKTEST_DISCLAIMER, type BacktestRunDetail, type BacktestStatus } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useMe } from "../../auth/use-me";
import { formatVnDateTime } from "../../notifications/notification-text";
import { BacktestEquityChart } from "./BacktestEquityChart";
import { BacktestMetricsGrid } from "./BacktestMetricsGrid";
import { BacktestTradesTable } from "./BacktestTradesTable";
import { BacktestWarningsBanner } from "./BacktestWarningsBanner";
import { BACKTEST_STATUS_LABELS, describeUniverse, messageForBacktestError } from "./backtest-form";
import { useBacktestRealtimeRefresh, useBacktestRun } from "./use-backtest";

const STATUS_BADGE_CLASS: Readonly<Record<BacktestStatus, string>> = {
  queued: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  running: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
  done: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  failed: "bg-destructive/15 text-destructive",
};

interface BacktestResultPageProperties {
  readonly id: string;
}

function BacktestDisclaimerBanner({ text }: { readonly text: string }) {
  return (
    <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
      {text}
    </p>
  );
}

function BacktestRunHeader({ run }: { readonly run: BacktestRunDetail }) {
  return (
    <section className="rounded-md border bg-panel p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{describeUniverse(run.spec)}</h2>
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASS[run.status]}`}>
          {BACKTEST_STATUS_LABELS[run.status]}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {run.spec.from} → {run.spec.to} · {run.resolvedSymbols.length} mã · Tạo lúc {formatVnDateTime(run.createdAt)}
      </p>
    </section>
  );
}

function BacktestRunBody({ run }: { readonly run: BacktestRunDetail }) {
  if (run.status === "queued" || run.status === "running") {
    return (
      <section role="status" className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">
        {run.status === "queued"
          ? "Backtest đang nằm trong hàng đợi xử lý. Trang sẽ tự động cập nhật khi có kết quả."
          : "Hệ thống đang chạy mô phỏng backtest. Trang sẽ tự động cập nhật khi hoàn tất."}
      </section>
    );
  }

  if (run.status === "failed") {
    return (
      <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
        {run.error ?? "Chạy backtest thất bại."}
      </div>
    );
  }

  if (!run.result) {
    return (
      <p className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">
        Kết quả chi tiết của lần chạy này không còn được lưu trữ.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <BacktestEquityChart equity={run.result.equity} benchmark={run.spec.benchmark} />
      <BacktestMetricsGrid metrics={run.result.metrics} />
      <BacktestTradesTable trades={run.result.trades} />
    </div>
  );
}

export function BacktestResultPage({ id }: BacktestResultPageProperties) {
  const { me } = useMe();
  const isVerified = me !== null && me.emailVerified;
  const runQuery = useBacktestRun(id, isVerified);
  useBacktestRealtimeRefresh(isVerified ? me.id : undefined, id);

  const disclaimerText = runQuery.data?.disclaimer ?? BACKTEST_DISCLAIMER;

  if (me !== null && !me.emailVerified) {
    return (
      <main className="mx-auto max-w-4xl space-y-4 p-4">
        <p role="status" className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">
          Hãy xác thực email trước khi sử dụng tính năng backtest.
        </p>
        <BacktestDisclaimerBanner text={BACKTEST_DISCLAIMER} />
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Kết quả backtest</h1>
        <Link to="/backtest" className="text-sm text-primary hover:underline">
          Quay lại danh sách
        </Link>
      </div>

      <BacktestDisclaimerBanner text={disclaimerText} />

      {runQuery.isLoading && (
        <p className="text-sm text-muted-foreground">Đang tải kết quả backtest...</p>
      )}

      {runQuery.isError && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
          {messageForBacktestError(runQuery.error)}
        </p>
      )}

      {runQuery.data && (
        <>
          <BacktestRunHeader run={runQuery.data} />
          <BacktestWarningsBanner warnings={runQuery.data.warnings} />
          <BacktestRunBody run={runQuery.data} />
        </>
      )}
    </main>
  );
}
