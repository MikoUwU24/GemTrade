import type { PerformanceMetrics } from "@gemtrade/contracts";

export const TRADING_DAYS_PER_YEAR = 250;
export const MIN_BETA_SESSIONS = 20;

const MIN_RETURNS_FOR_STD = 2;
const MIN_POINTS_FOR_RETURN = 2;

export interface NavPoint {
  readonly date: string;
  readonly nav: number;
  readonly netFlow: number;
}

export interface BenchmarkPoint {
  readonly date: string;
  readonly close: number;
}

export interface ComputeMetricsInput {
  readonly points: readonly NavPoint[];
  readonly benchmark: readonly BenchmarkPoint[];
  readonly riskFreeAnnual: number;
}

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number (got ${String(value)})`);
  }
}

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number (got ${String(value)})`);
  }
}

/** BR-90 daily time-weighted returns: r_t = (nav_t - netFlow_t) / nav_{t-1} - 1. */
export function dailyReturns(points: readonly NavPoint[]): number[] {
  if (points.length < MIN_POINTS_FOR_RETURN) {
    return [];
  }
  const returns: number[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1] as NavPoint;
    const current = points[index] as NavPoint;
    assertPositive(previous.nav, `nav[${String(index - 1)}]`);
    assertFinite(current.nav, `nav[${String(index)}]`);
    assertFinite(current.netFlow, `netFlow[${String(index)}]`);
    returns.push((current.nav - current.netFlow) / previous.nav - 1);
  }
  return returns;
}

function computeWealthMetrics(returns: readonly number[]): {
  readonly twr: number;
  readonly maxDrawdown: number;
} {
  let wealth = 1;
  let peak = 1;
  let maxDrawdown = 0;
  for (const periodReturn of returns) {
    wealth *= 1 + periodReturn;
    if (wealth > peak) {
      peak = wealth;
    }
    if (peak > 0) {
      const drawdown = (peak - wealth) / peak;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
  }
  return { twr: wealth - 1, maxDrawdown };
}

function meanOf(values: readonly number[]): number {
  let sum = 0;
  for (const value of values) {
    sum += value;
  }
  return sum / values.length;
}

function sampleStandardDeviation(values: readonly number[], mean: number): number {
  let sumSquaredDeviations = 0;
  for (const value of values) {
    const deviation = value - mean;
    sumSquaredDeviations += deviation * deviation;
  }
  return Math.sqrt(sumSquaredDeviations / (values.length - 1));
}

function indexBenchmark(benchmark: readonly BenchmarkPoint[]): {
  readonly closeByDate: ReadonlyMap<string, number>;
  readonly returnByDate: ReadonlyMap<string, number>;
} {
  const closeByDate = new Map<string, number>();
  const returnByDate = new Map<string, number>();
  for (let index = 0; index < benchmark.length; index += 1) {
    const current = benchmark[index] as BenchmarkPoint;
    assertPositive(current.close, `benchmark.close[${String(index)}]`);
    closeByDate.set(current.date, current.close);
    if (index > 0) {
      const previous = benchmark[index - 1] as BenchmarkPoint;
      returnByDate.set(current.date, current.close / previous.close - 1);
    }
  }
  return { closeByDate, returnByDate };
}

function computeBenchmarkTotalReturn(
  points: readonly NavPoint[],
  closeByDate: ReadonlyMap<string, number>,
): number | null {
  let firstClose: number | null = null;
  let lastClose: number | null = null;
  let commonCount = 0;
  for (const point of points) {
    const close = closeByDate.get(point.date);
    if (close !== undefined) {
      if (firstClose === null) {
        firstClose = close;
      }
      lastClose = close;
      commonCount += 1;
    }
  }
  if (commonCount < MIN_POINTS_FOR_RETURN || firstClose === null || lastClose === null) {
    return null;
  }
  return lastClose / firstClose - 1;
}

function computeBeta(
  points: readonly NavPoint[],
  portfolioReturns: readonly number[],
  benchmarkReturnByDate: ReadonlyMap<string, number>,
): number | null {
  const pairedPortfolio: number[] = [];
  const pairedBenchmark: number[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index] as NavPoint;
    const benchmarkReturn = benchmarkReturnByDate.get(point.date);
    if (benchmarkReturn !== undefined) {
      pairedPortfolio.push(portfolioReturns[index - 1] as number);
      pairedBenchmark.push(benchmarkReturn);
    }
  }
  if (pairedPortfolio.length < MIN_BETA_SESSIONS) {
    return null;
  }
  const meanPortfolio = meanOf(pairedPortfolio);
  const meanBenchmark = meanOf(pairedBenchmark);
  let covarianceSum = 0;
  let benchmarkVarianceSum = 0;
  for (let index = 0; index < pairedPortfolio.length; index += 1) {
    const benchmarkDeviation = (pairedBenchmark[index] as number) - meanBenchmark;
    covarianceSum += ((pairedPortfolio[index] as number) - meanPortfolio) * benchmarkDeviation;
    benchmarkVarianceSum += benchmarkDeviation * benchmarkDeviation;
  }
  return benchmarkVarianceSum === 0 ? null : covarianceSum / benchmarkVarianceSum;
}

/** Compute BR-90 performance metrics (currency-agnostic). */
export function computeMetrics(input: ComputeMetricsInput): PerformanceMetrics {
  assertFinite(input.riskFreeAnnual, "riskFreeAnnual");
  const { closeByDate, returnByDate } = indexBenchmark(input.benchmark);
  const returns = dailyReturns(input.points);
  if (returns.length === 0) {
    return {
      twr: null,
      maxDrawdown: null,
      volatility: null,
      sharpe: null,
      beta: null,
      alpha: null,
    };
  }

  const { twr, maxDrawdown } = computeWealthMetrics(returns);
  const sqrtTradingDays = Math.sqrt(TRADING_DAYS_PER_YEAR);

  let volatility: number | null = null;
  let sharpe: number | null = null;
  if (returns.length >= MIN_RETURNS_FOR_STD) {
    const meanReturn = meanOf(returns);
    const dailyStandardDeviation = sampleStandardDeviation(returns, meanReturn);
    volatility = dailyStandardDeviation * sqrtTradingDays;
    if (dailyStandardDeviation > 0) {
      const dailyRiskFree = input.riskFreeAnnual / TRADING_DAYS_PER_YEAR;
      sharpe = ((meanReturn - dailyRiskFree) / dailyStandardDeviation) * sqrtTradingDays;
    }
  }

  const benchmarkTotalReturn = computeBenchmarkTotalReturn(input.points, closeByDate);
  const alpha = benchmarkTotalReturn === null ? null : twr - benchmarkTotalReturn;
  const beta = computeBeta(input.points, returns, returnByDate);

  return { twr, maxDrawdown, volatility, sharpe, beta, alpha };
}
