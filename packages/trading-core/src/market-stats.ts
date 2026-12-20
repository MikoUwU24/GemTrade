import { PERIOD_KEYS, type PeriodKey, type PeriodReturns } from "@gemtrade/contracts";

import { notionalMinorUnits } from "./international-money.js";

/** One trading session; `date` is the exchange date. Prices are in the market's price units. */
export interface DailyBar {
  readonly date: string;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export interface CashDividend {
  readonly exDate: string;
  /** Wallet minor units × 10^cashPerShareScale, as stored in `corporate_actions`. */
  readonly cashPerShare: number;
  readonly cashPerShareScale: number;
}

const DAY_MS = 86_400_000;
const YEAR_DAYS = 365;
const PERCENT_HUNDREDTHS = 10_000;
const HUNDREDTHS = 100;
const DECIMAL_BASE = 10;
const ISO_DATE_LENGTH = 10;
const FIVE_SESSIONS = 5;
/** BR-205: fewer paired returns than this say too little about the last year. */
const BETA_MIN_PAIRS = 200;

const MONTHS_BACK: Partial<Record<PeriodKey, number>> = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12, "5Y": 60 };
const SESSIONS_BACK: Partial<Record<PeriodKey, number>> = { "1D": 1, "5D": FIVE_SESSIONS };

function isoDate(date: Date): string {
  return date.toISOString().slice(0, ISO_DATE_LENGTH);
}

function daysBefore(date: string, days: number): string {
  return isoDate(new Date(Date.parse(date) - days * DAY_MS));
}

/** Same day `months` earlier; a day the target month lacks becomes that month's last day. */
function monthsBefore(date: string, months: number): string {
  const source = new Date(date);
  const target = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() - months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(source.getUTCDate(), lastDay));
  return isoDate(target);
}

/** Percent change with two decimals; null when the base price is missing or not positive. */
export function percentChange(now: number, base: number | null | undefined): number | null {
  if (base === null || base === undefined || base <= 0) return null;
  return Math.round((now / base - 1) * PERCENT_HUNDREDTHS) / HUNDREDTHS;
}

function barsUpTo(bars: readonly DailyBar[], date: string): readonly DailyBar[] {
  return bars.filter((bar) => bar.date <= date);
}

function baseBarOf(history: readonly DailyBar[], period: PeriodKey): DailyBar | undefined {
  const last = history.at(-1);
  if (last === undefined || history.length === 1) return undefined;
  if (period === "ALL") return history[0];
  const sessions = SESSIONS_BACK[period];
  if (sessions !== undefined) return history.at(-1 - sessions);
  const months = MONTHS_BACK[period];
  const start = months === undefined ? `${Number(last.date.slice(0, "yyyy".length)) - 1}-12-31` : monthsBefore(last.date, months);
  return barsUpTo(history, start).at(-1);
}

/**
 * Percent change per period, measured from the last bar on or before `asOf` (bars ascending). A
 * period without a bar at or before its start is null, never estimated (BR-204).
 */
export function periodReturns(bars: readonly DailyBar[], asOf: string): PeriodReturns {
  const history = barsUpTo(bars, asOf);
  const last = history.at(-1);
  return Object.fromEntries(
    PERIOD_KEYS.map((period) => [
      period,
      last === undefined ? null : percentChange(last.close, baseBarOf(history, period)?.close),
    ]),
  ) as PeriodReturns;
}

function lastYearBars(bars: readonly DailyBar[], asOf: string): readonly DailyBar[] {
  const start = daysBefore(asOf, YEAR_DAYS);
  return bars.filter((bar) => bar.date >= start && bar.date <= asOf);
}

export function range52w(
  bars: readonly DailyBar[],
  asOf: string,
): { readonly high: number; readonly low: number } | null {
  const year = lastYearBars(bars, asOf);
  if (year.length === 0) return null;
  return { high: Math.max(...year.map((bar) => bar.high)), low: Math.min(...year.map((bar) => bar.low)) };
}

export function averageVolume(bars: readonly DailyBar[], sessions: number): number | null {
  if (bars.length < sessions) return null;
  const total = bars.slice(-sessions).reduce((sum, bar) => sum + bar.volume, 0);
  return Math.round(total / sessions);
}

/** Average of close × volume per session, in wallet minor units (S16 D3). */
export function averageTradedValueMinor(
  bars: readonly DailyBar[],
  input: { readonly sessions: number; readonly divisor: number },
): number | null {
  const { sessions, divisor } = input;
  if (bars.length < sessions) return null;
  const total = bars
    .slice(-sessions)
    .reduce((sum, bar) => sum + notionalMinorUnits({ quantity: bar.volume, price: bar.close, divisor, rounding: "down" }), 0);
  return Math.floor(total / sessions);
}

/** Dividends with an ex-date in the 365 days up to `asOf`, as a percentage of `price`. */
export function trailingDividendYieldPct(input: {
  readonly dividends: readonly CashDividend[];
  readonly price: number;
  readonly priceDivisor: number;
  readonly currencyMinorDigits: number;
  readonly asOf: string;
}): number | null {
  const { dividends, price, priceDivisor, currencyMinorDigits, asOf } = input;
  if (price <= 0) return null;
  const start = daysBefore(asOf, YEAR_DAYS);
  const minorPerMajor = DECIMAL_BASE ** currencyMinorDigits;
  const paid = dividends
    .filter((dividend) => dividend.exDate > start && dividend.exDate <= asOf)
    .reduce((sum, dividend) => sum + dividend.cashPerShare / DECIMAL_BASE ** dividend.cashPerShareScale / minorPerMajor, 0);
  const priceMajor = price / priceDivisor / minorPerMajor;
  return Math.round((paid / priceMajor) * PERCENT_HUNDREDTHS) / HUNDREDTHS;
}

interface ReturnPair {
  readonly asset: number;
  readonly benchmark: number;
}

function pairedLogReturns(asset: readonly DailyBar[], benchmark: readonly DailyBar[]): ReturnPair[] {
  const benchmarkCloses = new Map(benchmark.map((bar) => [bar.date, bar.close]));
  const closes = asset.flatMap((bar) => {
    const benchmarkClose = benchmarkCloses.get(bar.date);
    return benchmarkClose !== undefined && benchmarkClose > 0 && bar.close > 0
      ? [{ asset: bar.close, benchmark: benchmarkClose }]
      : [];
  });
  return closes.slice(1).map((close, index) => {
    const previous = closes[index] ?? close;
    return {
      asset: Math.log(close.asset / previous.asset),
      benchmark: Math.log(close.benchmark / previous.benchmark),
    };
  });
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Beta of daily log returns over the 365 days up to `asOf`; null below 200 paired returns (BR-205). */
export function beta(input: {
  readonly asset: readonly DailyBar[];
  readonly benchmark: readonly DailyBar[];
  readonly asOf: string;
}): number | null {
  const pairs = pairedLogReturns(lastYearBars(input.asset, input.asOf), lastYearBars(input.benchmark, input.asOf));
  if (pairs.length < BETA_MIN_PAIRS) return null;
  const assetMean = mean(pairs.map((pair) => pair.asset));
  const benchmarkMean = mean(pairs.map((pair) => pair.benchmark));
  const covariance = mean(pairs.map((pair) => (pair.asset - assetMean) * (pair.benchmark - benchmarkMean)));
  const variance = mean(pairs.map((pair) => (pair.benchmark - benchmarkMean) * (pair.benchmark - benchmarkMean)));
  return variance === 0 ? null : Math.round((covariance / variance) * HUNDREDTHS) / HUNDREDTHS;
}

function mergeIntraday(sessionDate: string, intraday: readonly DailyBar[]): DailyBar | null {
  const first = intraday[0];
  const last = intraday.at(-1);
  if (first === undefined || last === undefined) return null;
  return {
    date: sessionDate,
    open: first.open,
    high: Math.max(...intraday.map((bar) => bar.high)),
    low: Math.min(...intraday.map((bar) => bar.low)),
    close: last.close,
    volume: intraday.reduce((sum, bar) => sum + bar.volume, 0),
  };
}

/**
 * BR-201: the bar a page shows. In session it is today's bar built from the 15-minute bars, compared
 * with the last close before today; otherwise the latest daily bar and the one before it.
 */
export function effectiveBar(input: {
  readonly daily: readonly DailyBar[];
  readonly intraday: readonly DailyBar[];
  readonly sessionDate: string;
  readonly inSession: boolean;
}): { readonly bar: DailyBar | null; readonly previousClose: number | null } {
  const today = input.inSession ? mergeIntraday(input.sessionDate, input.intraday) : null;
  const bar = today ?? input.daily.at(-1) ?? null;
  if (bar === null) return { bar: null, previousClose: null };
  const previous = input.daily.filter((entry) => entry.date < bar.date).at(-1);
  return { bar, previousClose: previous?.close ?? null };
}
