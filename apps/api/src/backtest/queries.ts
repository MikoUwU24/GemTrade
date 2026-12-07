import {
  BACKTEST_DAILY_RUNS,
  BACKTEST_DISCLAIMER,
  BACKTEST_KEEP_RESULTS,
  backtestMetricsSchema,
  backtestResultSchema,
  backtestSpecSchema,
  backtestStatusSchema,
  type BacktestCreateResponse,
  type BacktestRunDetail,
  type BacktestRunSummary,
  type BacktestSpec,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import type { Kysely, Transaction } from "kysely";

const MS_PER_DAY = 86_400_000;

export interface EnqueueBacktestInput {
  readonly userId: string;
  readonly spec: BacktestSpec;
  readonly resolvedSymbols: readonly string[];
  readonly warnings: readonly string[];
  readonly now: Date;
}

export type EnqueueBacktestOutcome =
  | { readonly kind: "ok"; readonly run: BacktestCreateResponse }
  | { readonly kind: "daily_limit" };

export interface BacktestRunReference {
  readonly userId: string;
  readonly id: string;
}

interface BacktestRunJoinedRow {
  readonly id: string;
  readonly status: string;
  readonly spec: unknown;
  readonly resolved_symbols: string[];
  readonly warnings: string[];
  readonly created_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
  readonly error: string | null;
  readonly equity?: unknown;
  readonly trades?: unknown;
  readonly metrics: unknown;
}

function vnDayBounds(now: Date): { readonly start: Date; readonly end: Date } {
  const vnDate = tradingDateOf(now);
  const start = new Date(`${vnDate}T00:00:00+07:00`);
  const end = new Date(start.getTime() + MS_PER_DAY);
  return { start, end };
}

async function lockUser(trx: Transaction<DB>, userId: string): Promise<void> {
  await trx.selectFrom("users").select("id").where("id", "=", userId).forUpdate().execute();
}

async function countRunsOnVnDay(trx: Transaction<DB>, userId: string, now: Date): Promise<number> {
  const { start, end } = vnDayBounds(now);
  const { count } = await trx
    .selectFrom("backtest_runs")
    .select((builder) => builder.fn.countAll<string>().as("count"))
    .where("user_id", "=", userId)
    .where("created_at", ">=", start)
    .where("created_at", "<", end)
    .executeTakeFirstOrThrow();
  return Number(count);
}

function toSummary(row: BacktestRunJoinedRow): BacktestRunSummary {
  return {
    id: row.id,
    status: backtestStatusSchema.parse(row.status),
    spec: backtestSpecSchema.parse(row.spec),
    resolvedSymbolsCount: row.resolved_symbols.length,
    warnings: row.warnings,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at === null ? null : row.started_at.toISOString(),
    finishedAt: row.finished_at === null ? null : row.finished_at.toISOString(),
    error: row.error,
    metrics: row.metrics === null ? null : backtestMetricsSchema.parse(row.metrics),
  };
}

function toDetail(row: BacktestRunJoinedRow): BacktestRunDetail {
  const hasResult =
    row.equity !== null &&
    row.equity !== undefined &&
    row.trades !== null &&
    row.trades !== undefined &&
    row.metrics !== null &&
    row.metrics !== undefined;

  return {
    id: row.id,
    status: backtestStatusSchema.parse(row.status),
    spec: backtestSpecSchema.parse(row.spec),
    resolvedSymbols: row.resolved_symbols,
    warnings: row.warnings,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at === null ? null : row.started_at.toISOString(),
    finishedAt: row.finished_at === null ? null : row.finished_at.toISOString(),
    error: row.error,
    result: hasResult
      ? backtestResultSchema.parse({
          equity: row.equity,
          trades: row.trades,
          metrics: row.metrics,
          disclaimer: BACKTEST_DISCLAIMER,
        })
      : null,
    disclaimer: BACKTEST_DISCLAIMER,
  };
}

/** Counts runs on the caller's VN calendar day under a FOR UPDATE lock on the user row. */
export async function enqueueBacktestRun(
  db: Kysely<DB>,
  input: EnqueueBacktestInput,
): Promise<EnqueueBacktestOutcome> {
  return db.transaction().execute(async (trx): Promise<EnqueueBacktestOutcome> => {
    await lockUser(trx, input.userId);
    const countToday = await countRunsOnVnDay(trx, input.userId, input.now);
    if (countToday >= BACKTEST_DAILY_RUNS) {
      return { kind: "daily_limit" };
    }

    const created = await trx
      .insertInto("backtest_runs")
      .values({
        user_id: input.userId,
        spec: JSON.stringify(input.spec),
        resolved_symbols: [...input.resolvedSymbols],
        warnings: [...input.warnings],
        status: "queued",
        created_at: input.now,
      })
      .returning(["id", "status", "resolved_symbols", "warnings", "created_at"])
      .executeTakeFirstOrThrow();

    return {
      kind: "ok",
      run: {
        id: created.id,
        status: backtestStatusSchema.parse(created.status),
        resolvedSymbolsCount: created.resolved_symbols.length,
        warnings: created.warnings,
        createdAt: created.created_at.toISOString(),
      },
    };
  });
}

export async function listBacktestRuns(
  db: Kysely<DB>,
  userId: string,
): Promise<BacktestRunSummary[]> {
  const rows = await db
    .selectFrom("backtest_runs as run")
    .leftJoin("backtest_results as res", "res.run_id", "run.id")
    .select([
      "run.id",
      "run.status",
      "run.spec",
      "run.resolved_symbols",
      "run.warnings",
      "run.created_at",
      "run.started_at",
      "run.finished_at",
      "run.error",
      "res.metrics",
    ])
    .where("run.user_id", "=", userId)
    .orderBy("run.created_at", "desc")
    .orderBy("run.id", "desc")
    .limit(BACKTEST_KEEP_RESULTS)
    .execute();

  return rows.map(toSummary);
}

export async function findBacktestRun(
  db: Kysely<DB>,
  reference: BacktestRunReference,
): Promise<BacktestRunDetail | undefined> {
  const row = await db
    .selectFrom("backtest_runs as run")
    .leftJoin("backtest_results as res", "res.run_id", "run.id")
    .select([
      "run.id",
      "run.status",
      "run.spec",
      "run.resolved_symbols",
      "run.warnings",
      "run.created_at",
      "run.started_at",
      "run.finished_at",
      "run.error",
      "res.equity",
      "res.trades",
      "res.metrics",
    ])
    .where("run.id", "=", reference.id)
    .where("run.user_id", "=", reference.userId)
    .executeTakeFirst();

  return row === undefined ? undefined : toDetail(row);
}
