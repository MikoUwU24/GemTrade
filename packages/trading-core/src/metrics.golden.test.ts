import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { performanceMetricsSchema, RISK_FREE_RATE_ANNUAL } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  type BenchmarkPoint,
  computeMetrics,
  dailyReturns,
  MIN_BETA_SESSIONS,
  type NavPoint,
} from "./metrics.js";

const TOLERANCE = 1e-12;
const FIXTURES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/metrics");
const EXPECTED_FIXTURE_COUNT = 4;
const BASE_NAV = 1000;
const DAY_ONE_NAV = 1100;
const BENCHMARK_START = 1000;
const BENCHMARK_END = 1050;
const EXPECTED_SINGLE_TWR = 0.1;
const EXPECTED_SINGLE_ALPHA = 0.05;
const EVEN_STEP_RETURN = 0.01;
const ODD_STEP_RETURN = 0.02;
const BENCHMARK_EVEN_RETURN = 0.005;
const BENCHMARK_ODD_RETURN = 0.01;
const EXPECTED_BOUNDARY_BETA = 2;
const PAD_WIDTH = 2;
const DAY_ZERO = "2030-01-01";
const DAY_ONE = "2030-01-02";

interface MetricsFixture {
  readonly name: string;
  readonly description: string;
  readonly riskFreeAnnual: number;
  readonly points: readonly NavPoint[];
  readonly benchmark: readonly BenchmarkPoint[];
  readonly expectedDailyReturns: readonly number[];
  readonly expected: {
    readonly twr: number | null;
    readonly maxDrawdown: number | null;
    readonly volatility: number | null;
    readonly sharpe: number | null;
    readonly beta: number | null;
    readonly alpha: number | null;
  };
}

function loadFixtures(): readonly MetricsFixture[] {
  const files = readdirSync(FIXTURES_DIR)
    .filter((fileName) => fileName.endsWith(".json"))
    .sort();
  return files.map(
    (fileName) => JSON.parse(readFileSync(resolve(FIXTURES_DIR, fileName), "utf8")) as MetricsFixture,
  );
}

function assertCloseOrNull(actual: number | null, expected: number | null): void {
  if (expected === null) {
    expect(actual).toBeNull();
    return;
  }
  expect(actual).not.toBeNull();
  expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(TOLERANCE);
}

function buildAlternatingSeries(returnCount: number): {
  points: NavPoint[];
  benchmark: BenchmarkPoint[];
} {
  let nav = BASE_NAV;
  let close = BENCHMARK_START;
  const points: NavPoint[] = [{ date: "2030-05-00", nav, netFlow: 0 }];
  const benchmark: BenchmarkPoint[] = [{ date: "2030-05-00", close }];
  for (let index = 1; index <= returnCount; index += 1) {
    const date = `2030-05-${String(index).padStart(PAD_WIDTH, "0")}`;
    nav *= 1 + (index % PAD_WIDTH === 1 ? EVEN_STEP_RETURN : ODD_STEP_RETURN);
    close *= 1 + (index % PAD_WIDTH === 1 ? BENCHMARK_EVEN_RETURN : BENCHMARK_ODD_RETURN);
    points.push({ date, nav, netFlow: 0 });
    benchmark.push({ date, close });
  }
  return { points, benchmark };
}

describe("BR-90 performance metrics golden fixtures", () => {
  const fixtures = loadFixtures();

  it("loads all golden fixture files", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(EXPECTED_FIXTURE_COUNT);
  });

  it.each(fixtures)("$name: $description", (fixture) => {
    const returns = dailyReturns(fixture.points);
    expect(returns).toHaveLength(fixture.expectedDailyReturns.length);
    for (const [index, expectedValue] of fixture.expectedDailyReturns.entries()) {
      expect(Math.abs((returns[index] as number) - expectedValue)).toBeLessThanOrEqual(TOLERANCE);
    }

    const metrics = computeMetrics({
      points: fixture.points,
      benchmark: fixture.benchmark,
      riskFreeAnnual: fixture.riskFreeAnnual,
    });
    expect(performanceMetricsSchema.parse(metrics)).toEqual(metrics);

    assertCloseOrNull(metrics.twr, fixture.expected.twr);
    assertCloseOrNull(metrics.maxDrawdown, fixture.expected.maxDrawdown);
    assertCloseOrNull(metrics.volatility, fixture.expected.volatility);
    assertCloseOrNull(metrics.sharpe, fixture.expected.sharpe);
    assertCloseOrNull(metrics.beta, fixture.expected.beta);
    assertCloseOrNull(metrics.alpha, fixture.expected.alpha);
  });
});

describe("BR-90 performance metrics short and flat series", () => {
  it("returns all nulls for empty or single-point NAV series", () => {
    const empty = {
      twr: null,
      maxDrawdown: null,
      volatility: null,
      sharpe: null,
      beta: null,
      alpha: null,
    };
    expect(dailyReturns([])).toEqual([]);
    expect(dailyReturns([{ date: DAY_ZERO, nav: BASE_NAV, netFlow: 0 }])).toEqual([]);
    expect(
      computeMetrics({ points: [], benchmark: [], riskFreeAnnual: RISK_FREE_RATE_ANNUAL }),
    ).toEqual(empty);
    expect(
      computeMetrics({
        points: [{ date: DAY_ZERO, nav: BASE_NAV, netFlow: 0 }],
        benchmark: [{ date: DAY_ZERO, close: BENCHMARK_START }],
        riskFreeAnnual: RISK_FREE_RATE_ANNUAL,
      }),
    ).toEqual(empty);
  });

  it("returns null volatility/sharpe/beta for a 2-point series while computing twr/drawdown/alpha", () => {
    const metrics = computeMetrics({
      points: [
        { date: DAY_ZERO, nav: BASE_NAV, netFlow: 0 },
        { date: DAY_ONE, nav: DAY_ONE_NAV, netFlow: 0 },
      ],
      benchmark: [
        { date: DAY_ZERO, close: BENCHMARK_START },
        { date: DAY_ONE, close: BENCHMARK_END },
      ],
      riskFreeAnnual: RISK_FREE_RATE_ANNUAL,
    });
    assertCloseOrNull(metrics.twr, EXPECTED_SINGLE_TWR);
    assertCloseOrNull(metrics.maxDrawdown, 0);
    expect(metrics.volatility).toBeNull();
    expect(metrics.sharpe).toBeNull();
    expect(metrics.beta).toBeNull();
    assertCloseOrNull(metrics.alpha, EXPECTED_SINGLE_ALPHA);
  });
});

describe("BR-90 performance metrics boundaries and guards", () => {
  it("returns null sharpe when volatility is zero and null beta when benchmark variance is zero", () => {
    const flatPoints: NavPoint[] = Array.from({ length: MIN_BETA_SESSIONS + 1 }, (_, index) => ({
      date: `2030-06-${String(index + 1).padStart(PAD_WIDTH, "0")}`,
      nav: BASE_NAV,
      netFlow: 0,
    }));
    const flatBenchmark: BenchmarkPoint[] = flatPoints.map((point) => ({
      date: point.date,
      close: BENCHMARK_START,
    }));
    const metrics = computeMetrics({
      points: flatPoints,
      benchmark: flatBenchmark,
      riskFreeAnnual: RISK_FREE_RATE_ANNUAL,
    });
    expect(metrics.twr).toBe(0);
    expect(metrics.maxDrawdown).toBe(0);
    expect(metrics.volatility).toBe(0);
    expect(metrics.sharpe).toBeNull();
    expect(metrics.beta).toBeNull();
    expect(metrics.alpha).toBe(0);
  });

  it("enforces the exact 20-session boundary for beta", () => {
    const nineteen = buildAlternatingSeries(MIN_BETA_SESSIONS - 1);
    expect(
      computeMetrics({ ...nineteen, riskFreeAnnual: RISK_FREE_RATE_ANNUAL }).beta,
    ).toBeNull();

    const twenty = buildAlternatingSeries(MIN_BETA_SESSIONS);
    assertCloseOrNull(
      computeMetrics({ ...twenty, riskFreeAnnual: RISK_FREE_RATE_ANNUAL }).beta,
      EXPECTED_BOUNDARY_BETA,
    );
  });
});

describe("BR-90 performance metrics input validation", () => {
  it("throws RangeError on non-positive previous NAV", () => {
    expect(() =>
      dailyReturns([
        { date: DAY_ZERO, nav: 0, netFlow: 0 },
        { date: DAY_ONE, nav: BASE_NAV, netFlow: 0 },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      dailyReturns([
        { date: DAY_ZERO, nav: -BASE_NAV, netFlow: 0 },
        { date: DAY_ONE, nav: BASE_NAV, netFlow: 0 },
      ]),
    ).toThrow(RangeError);
  });

  it("throws RangeError on non-positive benchmark close or non-finite risk-free rate", () => {
    const validPoints: NavPoint[] = [
      { date: DAY_ZERO, nav: BASE_NAV, netFlow: 0 },
      { date: DAY_ONE, nav: DAY_ONE_NAV, netFlow: 0 },
    ];
    expect(() =>
      computeMetrics({
        points: validPoints,
        benchmark: [
          { date: DAY_ZERO, close: 0 },
          { date: DAY_ONE, close: BENCHMARK_END },
        ],
        riskFreeAnnual: RISK_FREE_RATE_ANNUAL,
      }),
    ).toThrow(RangeError);
    expect(() =>
      computeMetrics({
        points: validPoints,
        benchmark: [],
        riskFreeAnnual: Number.NaN,
      }),
    ).toThrow(RangeError);
  });
});
