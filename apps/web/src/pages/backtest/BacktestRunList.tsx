import type { BacktestRunSummary, BacktestStatus } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { formatVnDateTime } from "../../notifications/notification-text";
import {
  BACKTEST_STATUS_LABELS,
  describeUniverse,
  formatTwr,
  type UniverseNameLookup,
} from "./backtest-form";

const STATUS_BADGE_CLASS: Readonly<Record<BacktestStatus, string>> = {
  queued: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  running: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
  done: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  failed: "bg-destructive/15 text-destructive",
};

interface BacktestRunListProperties {
  readonly runs: readonly BacktestRunSummary[];
  readonly lookup: UniverseNameLookup;
}

function BacktestRunRow({
  run,
  lookup,
}: {
  readonly run: BacktestRunSummary;
  readonly lookup: UniverseNameLookup;
}) {
  return (
    <li className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{describeUniverse(run.spec, lookup)}</span>
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASS[run.status]}`}>
            {BACKTEST_STATUS_LABELS[run.status]}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {run.spec.from} → {run.spec.to} · Tạo lúc {formatVnDateTime(run.createdAt)}
        </p>
      </div>
      <div className="flex items-center gap-4">
        <div className="text-right">
          <p className="text-xs text-muted-foreground">TWR</p>
          <p className="font-mono text-sm font-semibold">{formatTwr(run.metrics?.twr)}</p>
        </div>
        <Link
          to="/backtest/$id"
          params={{ id: run.id }}
          className="text-sm font-medium text-primary hover:underline"
        >
          Xem chi tiết
        </Link>
      </div>
    </li>
  );
}

export function BacktestRunList({ runs, lookup }: BacktestRunListProperties) {
  if (runs.length === 0) {
    return (
      <p className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">
        Bạn chưa có lần chạy backtest nào.
      </p>
    );
  }
  return (
    <ul className="divide-y rounded-md border bg-panel">
      {runs.map((run) => (
        <BacktestRunRow key={run.id} run={run} lookup={lookup} />
      ))}
    </ul>
  );
}
