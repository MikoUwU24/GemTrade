import {
  INTERNATIONAL_BENCHMARK_SYMBOL,
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  RISK_FREE_RATE_ANNUAL,
  type BenchmarkSymbol,
  type PerformanceAccount,
  type PerformanceInternational,
  type PerformanceMetrics,
  type PerformanceQuery,
  type PerformanceRange,
  type PerformanceResult,
  type PerformanceSeason,
  type PerformanceSeriesPoint,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  computeMetrics,
  dailyReturns,
  type BenchmarkPoint,
  type NavPoint,
} from "@gemtrade/trading-core";
import type { FastifyBaseLogger } from "fastify";
import { type Kysely, sql } from "kysely";

import { alignToUsSessions, buildInternationalExtras, isInternationalScope } from "./international.js";
import { buildSeasonExtras, fetchSeasonBenchmark, findSeasonMarket } from "./season.js";

const PG_UNDEFINED_TABLE_CODE = "42P01";
const DEFAULT_CURRENCY = "VND";
const INTERNATIONAL_CURRENCY = "USD";
const LAST_INDEX = -1;
const NORMALIZED_BASE = 100;
const DAYS_IN_WEEK = 7;
const MONTHS_1M = 1;
const MONTHS_3M = 3;
const MONTHS_6M = 6;
const MONTHS_1Y = 12;
const DATE_PAD = 2;
const YEAR_PAD = 4;

const EMPTY_METRICS: PerformanceMetrics = {
  twr: null,
  maxDrawdown: null,
  volatility: null,
  sharpe: null,
  beta: null,
  alpha: null,
};

export class PerformanceDataMissingError extends Error {
  constructor(
    message = "Benchmark table gold.benchmark_daily does not exist. Run the dbt benchmark_daily job.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PerformanceDataMissingError";
  }
}

interface RawAccountNavRow {
  readonly account_id: string;
  readonly date: string;
  readonly currency: string;
  readonly nav: number;
  readonly net_flow: number;
}

interface RawBenchmarkRow {
  readonly date: string;
  readonly close: number;
}

function isUndefinedTableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === PG_UNDEFINED_TABLE_CODE
  );
}

async function withBenchmarkTableCheck<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error: unknown) {
    if (isUndefinedTableError(error)) {
      throw new PerformanceDataMissingError(
        "Benchmark table gold.benchmark_daily does not exist. Run the dbt benchmark_daily job.",
        { cause: error },
      );
    }
    throw error;
  }
}

function accountKindsFor(
  account: PerformanceAccount,
): readonly ("base" | "derivatives" | "international")[] {
  switch (account) {
    case "base":
      return ["base"];
    case "derivatives":
      return ["derivatives"];
    case "combined":
      return ["base", "derivatives"];
    case "international":
      return ["international"];
  }
}

function parseIsoDate(isoDate: string): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
} {
  const [yearPart, monthPart, dayPart] = isoDate.split("-");
  return {
    year: Number(yearPart),
    month: Number(monthPart),
    day: Number(dayPart),
  };
}

function formatUtcDate(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(YEAR_PAD, "0");
  const month = String(date.getUTCMonth() + 1).padStart(DATE_PAD, "0");
  const day = String(date.getUTCDate()).padStart(DATE_PAD, "0");
  return `${year}-${month}-${day}`;
}

function subtractCalendarMonths(isoDate: string, months: number): string {
  const { year, month, day } = parseIsoDate(isoDate);
  const targetFirst = new Date(Date.UTC(year, month - 1 - months, 1));
  const lastDayOfTargetMonth = new Date(
    Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);
  return formatUtcDate(
    new Date(Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth(), clampedDay)),
  );
}

function subtractCalendarDays(isoDate: string, days: number): string {
  const { year, month, day } = parseIsoDate(isoDate);
  return formatUtcDate(new Date(Date.UTC(year, month - 1, day - days)));
}

function cutoffDateForRange(latestDate: string, range: PerformanceRange): string | null {
  switch (range) {
    case "all":
      return null;
    case "1w":
      return subtractCalendarDays(latestDate, DAYS_IN_WEEK);
    case "1m":
      return subtractCalendarMonths(latestDate, MONTHS_1M);
    case "3m":
      return subtractCalendarMonths(latestDate, MONTHS_3M);
    case "6m":
      return subtractCalendarMonths(latestDate, MONTHS_6M);
    case "1y":
      return subtractCalendarMonths(latestDate, MONTHS_1Y);
    case "ytd": {
      const { year } = parseIsoDate(latestDate);
      return `${String(year).padStart(YEAR_PAD, "0")}-01-01`;
    }
  }
}

function sumValues(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) {
    total += value;
  }
  return total;
}

/**
 * Combines per-account daily NAV rows (sorted by date ASC) into a single series.
 * If an account that already started its NAV series has no row on a later date,
 * its latest known NAV is carried forward with net_flow = 0. Accounts that have
 * not started yet are excluded from earlier dates.
 */
function combineAccountNavRows(rows: readonly RawAccountNavRow[]): NavPoint[] {
  const lastNavByAccount = new Map<string, number>();
  const points: NavPoint[] = [];

  let index = 0;
  while (index < rows.length) {
    const currentDate = (rows[index] as RawAccountNavRow).date;
    let netFlow = 0;
    while (index < rows.length && (rows[index] as RawAccountNavRow).date === currentDate) {
      const row = rows[index] as RawAccountNavRow;
      lastNavByAccount.set(row.account_id, Number(row.nav));
      netFlow += Number(row.net_flow);
      index += 1;
    }
    points.push({
      date: currentDate,
      nav: sumValues(lastNavByAccount.values()),
      netFlow,
    });
  }

  return points;
}

async function fetchUserNavSeries(
  db: Kysely<DB>,
  userId: string,
  options: { readonly account: PerformanceAccount; readonly accountId?: string },
): Promise<{ readonly currency: string; readonly points: readonly NavPoint[] }> {
  const result =
    options.accountId !== undefined
      ? await sql<RawAccountNavRow>`
          SELECT
            n.account_id::text AS account_id,
            to_char(n.date, 'YYYY-MM-DD') AS date,
            n.currency,
            n.nav::double precision AS nav,
            n.net_flow::double precision AS net_flow
          FROM public.portfolio_nav_daily n
          INNER JOIN public.paper_accounts a ON a.id = n.account_id
          WHERE a.id = ${options.accountId}::uuid
            AND a.user_id = ${userId}::uuid
          ORDER BY n.date ASC, n.account_id ASC
        `.execute(db)
      : await sql<RawAccountNavRow>`
          SELECT
            n.account_id::text AS account_id,
            to_char(n.date, 'YYYY-MM-DD') AS date,
            n.currency,
            n.nav::double precision AS nav,
            n.net_flow::double precision AS net_flow
          FROM public.portfolio_nav_daily n
          INNER JOIN public.paper_accounts a ON a.id = n.account_id
          WHERE a.user_id = ${userId}::uuid
            AND a.status = 'active'
            AND a.purpose = 'personal'
            AND a.kind IN (${sql.join(accountKindsFor(options.account).map((kind) => sql`${kind}`))})
          ORDER BY n.date ASC, n.account_id ASC
        `.execute(db);

  const currency = result.rows[0]?.currency ?? DEFAULT_CURRENCY;
  const points = combineAccountNavRows(result.rows);
  return { currency, points };
}

async function fetchSp500Bars(
  db: Kysely<DB>,
  lastNavDate: string,
): Promise<readonly BenchmarkPoint[]> {
  const result = await sql<RawBenchmarkRow>`
    SELECT to_char(date, 'YYYY-MM-DD') AS date, close::double precision AS close
    FROM public.ohlcv_1d
    WHERE symbol = ${INTERNATIONAL_BENCHMARK_SYMBOL}
      AND date < ${lastNavDate}::date
    ORDER BY date ASC
  `.execute(db);
  return result.rows.map((row) => ({ date: row.date, close: Number(row.close) }));
}

async function ensureBenchmarkTableExists(db: Kysely<DB>): Promise<void> {
  await withBenchmarkTableCheck(async () =>
    sql`SELECT 1 FROM gold.benchmark_daily LIMIT 1`.execute(db),
  );
}

async function fetchBenchmarkSeries(
  db: Kysely<DB>,
  input: { readonly symbol: BenchmarkSymbol; readonly from: string; readonly to: string },
): Promise<readonly BenchmarkPoint[]> {
  const result = await withBenchmarkTableCheck(async () =>
    sql<RawBenchmarkRow>`
      SELECT
        to_char(date, 'YYYY-MM-DD') AS date,
        close::double precision AS close
      FROM gold.benchmark_daily
      WHERE symbol = ${input.symbol}
        AND date >= ${input.from}::date
        AND date <= ${input.to}::date
      ORDER BY date ASC
    `.execute(db),
  );

  return result.rows.map((row) => ({
    date: row.date,
    close: Number(row.close),
  }));
}

function buildNormalizedSeries(
  points: readonly NavPoint[],
  benchmark: readonly BenchmarkPoint[],
): PerformanceSeriesPoint[] {
  const returns = dailyReturns(points);
  const closeByDate = new Map(benchmark.map((point) => [point.date, point.close]));

  let benchmarkBaseClose: number | null = null;
  for (const point of points) {
    const close = closeByDate.get(point.date);
    if (close !== undefined && close > 0) {
      benchmarkBaseClose = close;
      break;
    }
  }

  let normalizedPortfolio = NORMALIZED_BASE;
  const series: PerformanceSeriesPoint[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index] as NavPoint;
    if (index > 0) {
      const periodReturn = returns[index - 1] as number;
      normalizedPortfolio *= 1 + periodReturn;
    }
    const benchmarkClose = closeByDate.get(point.date);
    const normalizedBenchmark =
      benchmarkClose === undefined || benchmarkBaseClose === null
        ? null
        : (benchmarkClose / benchmarkBaseClose) * NORMALIZED_BASE;

    series.push({
      date: point.date,
      portfolio: normalizedPortfolio,
      benchmark: normalizedBenchmark,
    });
  }
  return series;
}

function windowFor(points: readonly NavPoint[], range: PerformanceRange): readonly NavPoint[] {
  const latestPoint = points[points.length - 1] as NavPoint;
  const cutoff = cutoffDateForRange(latestPoint.date, range);
  return cutoff === null ? points : points.filter((point) => point.date >= cutoff);
}

interface PerformanceScope {
  readonly international: boolean;
  readonly currency: string;
  readonly points: readonly NavPoint[];
  readonly aligned: ReturnType<typeof alignToUsSessions> | null;
  readonly extras: { readonly international?: PerformanceInternational; readonly season?: PerformanceSeason };
}

async function loadSeasonScope(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly accountId: string; readonly query: PerformanceQuery; readonly market: InternationalMarket },
): Promise<PerformanceScope> {
  const { userId, accountId, query, market } = input;
  const { points } = await fetchUserNavSeries(db, userId, { account: query.account, accountId });
  const first = points[0];
  const last = points.at(LAST_INDEX);
  const benchmark =
    first === undefined || last === undefined
      ? []
      : await fetchSeasonBenchmark(db, { market, from: first.date, to: last.date });
  return {
    international: true,
    currency: INTERNATIONAL_MARKETS[market].currency,
    points,
    aligned: { points: [...points], benchmark: [...benchmark] },
    extras: { season: await buildSeasonExtras(db, { market, accountId, points }) },
  };
}

async function loadScope(
  deps: { readonly db: Kysely<DB>; readonly log: Pick<FastifyBaseLogger, "warn"> },
  userId: string,
  query: PerformanceQuery,
): Promise<PerformanceScope> {
  const { db, log } = deps;
  const seasonMarket = await findSeasonMarket(db, { userId, accountId: query.accountId });
  if (seasonMarket !== null && query.accountId !== undefined) {
    return loadSeasonScope(db, { userId, accountId: query.accountId, query, market: seasonMarket });
  }
  const international = await isInternationalScope(db, userId, query);
  const { currency: storedCurrency, points: rawPoints } = await fetchUserNavSeries(db, userId, {
    account: query.account,
    ...(query.accountId === undefined ? {} : { accountId: query.accountId }),
  });
  const lastRaw = rawPoints.at(LAST_INDEX);
  const aligned =
    international && lastRaw !== undefined
      ? alignToUsSessions(rawPoints, await fetchSp500Bars(db, lastRaw.date))
      : null;
  const points = aligned?.points ?? rawPoints;
  const extras = international
    ? {
        international: await buildInternationalExtras(db, {
          userId,
          accountId: query.accountId,
          points,
          latestNavUsdCents: lastRaw === undefined ? null : Math.round(lastRaw.nav),
          log,
        }),
      }
    : {};
  const currency = international ? INTERNATIONAL_CURRENCY : storedCurrency;
  return { international, currency, points, aligned, extras };
}

export async function getUserPerformance(
  deps: { readonly db: Kysely<DB>; readonly log: Pick<FastifyBaseLogger, "warn"> },
  userId: string,
  query: PerformanceQuery,
): Promise<PerformanceResult> {
  const { db } = deps;
  const { international, currency, points, aligned, extras } = await loadScope(deps, userId, query);
  if (points.length === 0) {
    if (!international) await ensureBenchmarkTableExists(db);
    return {
      currency,
      range: query.range,
      from: null,
      to: null,
      series: [],
      metrics: EMPTY_METRICS,
      ...extras,
    };
  }

  const windowPoints = windowFor(points, query.range);
  const from = (windowPoints[0] as NavPoint).date;
  const to = (windowPoints[windowPoints.length - 1] as NavPoint).date;
  const benchmark = aligned
    ? aligned.benchmark.filter((point) => point.date >= from && point.date <= to)
    : await fetchBenchmarkSeries(db, { symbol: query.benchmark, from, to });

  const series = buildNormalizedSeries(windowPoints, benchmark);
  const metrics = computeMetrics({
    points: windowPoints,
    benchmark,
    riskFreeAnnual: RISK_FREE_RATE_ANNUAL,
  });

  return { currency, range: query.range, from, to, series, metrics, ...extras };
}
