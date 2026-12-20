import { readFileSync } from "node:fs";

import { CURRENCY_MINOR_DIGITS, INTERNATIONAL_MARKETS, type InternationalMarket, type PeriodReturns } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  averageTradedValueMinor,
  averageVolume,
  beta,
  type DailyBar,
  effectiveBar,
  periodReturns,
  range52w,
  trailingDividendYieldPct,
} from "./market-stats.js";

type ClosePair = readonly [date: string, close: number];

interface Fixture {
  readonly asOf: string;
  /** One bar on every period start, so each expected value has one reading. */
  readonly periodBars: readonly ClosePair[];
  readonly returns: readonly { name: string; bars: "periodBars" | readonly ClosePair[]; asOf: string; expected: PeriodReturns }[];
  readonly range: readonly {
    name: string;
    asOf: string;
    bars: readonly (readonly [date: string, close: number, high: number, low: number])[];
    expected: { high: number; low: number } | null;
  }[];
  readonly averageVolume: readonly { volumes: readonly number[]; sessions: number; expected: number | null }[];
  readonly averageTradedValue: readonly {
    market: InternationalMarket;
    volume: number;
    close: number;
    sessions: number;
    expected: number | null;
  }[];
  readonly dividendYield: readonly {
    name: string;
    market: InternationalMarket;
    price: number;
    dividends: readonly (readonly [exDate: string, cashPerShare: number, scale: number])[];
    expected: number | null;
  }[];
  readonly beta: {
    readonly upLogReturn: number;
    readonly downLogReturn: number;
    readonly startPrice: number;
    readonly benchmarkSessions: number;
    readonly cases: readonly { name: string; assetSessions: number; assetFactor: number; expected: number | null }[];
  };
  readonly session: {
    readonly sessionDate: string;
    readonly daily: readonly ClosePair[];
    readonly intraday: readonly Omit<DailyBar, "date">[];
    readonly merged: Omit<DailyBar, "date">;
    readonly previousClose: number;
  };
}

const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/market-stats/cases.json", import.meta.url), "utf8"),
) as Fixture;

const DAY_MS = 86_400_000;
const ISO_DATE_LENGTH = 10;
const DEFAULT_VOLUME = 1000;

function flatBar(date: string, close: number, volume = DEFAULT_VOLUME): DailyBar {
  return { date, open: close, high: close, low: close, close, volume };
}

function series(pairs: readonly ClosePair[]): DailyBar[] {
  return pairs.map(([date, close]) => flatBar(date, close));
}

describe("periodReturns (RFS1, BR-204)", () => {
  it.each(FIXTURE.returns)("$name", ({ bars, asOf, expected }) => {
    expect(periodReturns(series(bars === "periodBars" ? FIXTURE.periodBars : bars), asOf)).toEqual(expected);
  });

  it("is null only for periods longer than the history", () => {
    const returns = periodReturns(series(FIXTURE.periodBars.slice(1)), FIXTURE.asOf);
    expect(returns["5Y"]).toBeNull();
    expect(returns.ALL).toBe(returns["1Y"]);
    expect(returns["1Y"]).not.toBeNull();
  });
});

describe("range52w (RFS2)", () => {
  it.each(FIXTURE.range)("$name", ({ bars, asOf, expected }) => {
    const history = bars.map(([date, close, high, low]) => ({ ...flatBar(date, close), high, low }));
    expect(range52w(history, asOf)).toEqual(expected);
  });
});

describe("averages", () => {
  it.each(FIXTURE.averageVolume)("volume over $sessions sessions is $expected", ({ volumes, sessions, expected }) => {
    expect(averageVolume(volumes.map((volume) => flatBar(FIXTURE.asOf, 1, volume)), sessions)).toBe(expected);
  });

  it.each(FIXTURE.averageTradedValue)(
    "traded value on $market is in wallet minor units: $volume × $close gives $expected",
    ({ market, volume, close, sessions, expected }) => {
      const divisor = INTERNATIONAL_MARKETS[market].priceDivisor;
      expect(averageTradedValueMinor([flatBar(FIXTURE.asOf, close, volume)], { sessions, divisor })).toBe(expected);
    },
  );
});

describe("trailingDividendYieldPct (RFS3)", () => {
  it.each(FIXTURE.dividendYield)("$name", ({ market, price, dividends, expected }) => {
    const { currency, priceDivisor } = INTERNATIONAL_MARKETS[market];
    const actual = trailingDividendYieldPct({
      dividends: dividends.map(([exDate, cashPerShare, cashPerShareScale]) => ({ exDate, cashPerShare, cashPerShareScale })),
      price,
      priceDivisor,
      currencyMinorDigits: CURRENCY_MINOR_DIGITS[currency],
      asOf: FIXTURE.asOf,
    });
    expect(actual).toBe(expected);
  });
});

describe("beta (RFS4, BR-205)", () => {
  const { upLogReturn, downLogReturn, startPrice, benchmarkSessions, cases } = FIXTURE.beta;

  /** `sessions` closes ending at `asOf`; log returns alternate up and down, multiplied by `factor`. */
  function walk(sessions: number, factor: number, asOf = FIXTURE.asOf): DailyBar[] {
    let logPrice = Math.log(startPrice);
    return Array.from({ length: sessions }, (_, index) => {
      const sessionsLeft = sessions - 1 - index;
      const isEvenSession = sessionsLeft % (1 + 1) === 0;
      if (index > 0) logPrice += factor * (isEvenSession ? upLogReturn : downLogReturn);
      const date = new Date(Date.parse(asOf) - sessionsLeft * DAY_MS).toISOString().slice(0, ISO_DATE_LENGTH);
      return flatBar(date, Math.round(Math.exp(logPrice)));
    });
  }

  it.each(cases)("$name gives $expected", ({ assetSessions, assetFactor, expected }) => {
    const actual = beta({ asset: walk(assetSessions, assetFactor), benchmark: walk(benchmarkSessions, 1), asOf: FIXTURE.asOf });
    expect(actual).toBe(expected);
  });

  it("does not count sessions older than 365 days", () => {
    const oldAsOf = "2024-12-18";
    const asset = walk(benchmarkSessions, 1, oldAsOf);
    expect(beta({ asset, benchmark: asset, asOf: FIXTURE.asOf })).toBeNull();
    expect(beta({ asset, benchmark: asset, asOf: oldAsOf })).toBe(1);
  });

  it("is null when the benchmark never moves", () => {
    const benchmark = walk(benchmarkSessions, 1).map((entry) => ({ ...entry, close: startPrice }));
    expect(beta({ asset: walk(benchmarkSessions, 1), benchmark, asOf: FIXTURE.asOf })).toBeNull();
  });
});

describe("effectiveBar (RFS7, BR-201)", () => {
  const { sessionDate, merged, previousClose } = FIXTURE.session;
  const daily = series(FIXTURE.session.daily);
  const intraday = FIXTURE.session.intraday.map((entry) => ({ ...entry, date: sessionDate }));

  it("builds today's bar from the 15-minute bars in session", () => {
    expect(effectiveBar({ daily: daily.slice(0, -1), intraday, sessionDate, inSession: true })).toEqual({
      bar: { date: sessionDate, ...merged },
      previousClose,
    });
  });

  it("compares with the close before today even when today's daily bar already exists", () => {
    expect(effectiveBar({ daily, intraday, sessionDate, inSession: true }).previousClose).toBe(previousClose);
  });

  it("keeps the daily bar outside the session or before the first 15-minute bar", () => {
    const expected = { bar: daily.at(-1), previousClose };
    expect(effectiveBar({ daily, intraday, sessionDate, inSession: false })).toEqual(expected);
    expect(effectiveBar({ daily, intraday: [], sessionDate, inSession: true })).toEqual(expected);
  });

  it("has no previous close with a single bar, and no bar without history", () => {
    expect(effectiveBar({ daily: daily.slice(0, 1), intraday: [], sessionDate, inSession: false })).toEqual({
      bar: daily[0],
      previousClose: null,
    });
    expect(effectiveBar({ daily: [], intraday: [], sessionDate, inSession: false })).toEqual({ bar: null, previousClose: null });
  });
});
