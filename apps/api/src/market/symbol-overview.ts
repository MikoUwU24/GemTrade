import {
  type Currency,
  CURRENCY_MINOR_DIGITS,
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  isInternationalMarket,
  type Market,
  MARKET_TIME_ZONE,
  type MarketPageRow,
  quoteUnitsOf,
  type SymbolOverviewResponse,
  symbolOverviewResponseSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  averageTradedValueMinor,
  averageVolume,
  beta,
  type DailyBar,
  effectiveBar,
  periodReturns,
  range52w,
  trailingDividendYieldPct,
  tradingDateOf,
} from "@gemtrade/trading-core";
import type { Kysely } from "kysely";

import { InstrumentNotFound } from "../problem.js";
import { loadDailyBars } from "./basket-snapshot.js";
import { findInstrument } from "./queries.js";
import { loadOpenSession, loadSessionBars, type SessionBar } from "./session-bars.js";
import { readThrough, type ReadThroughDeps } from "./valkey-read-through.js";

const OVERVIEW_TTL_SECONDS = 900;
const AVERAGE_SESSIONS = 20;
const PEERS_COUNT = 10;
const VN_BENCHMARK = "VNINDEX";
const VN_PRICE_DIVISOR = 1;
/** Contract count × index points is not money, so these kinds have no traded value. */
const KINDS_WITHOUT_TRADED_VALUE = new Set(["index", "future"]);

interface OverviewInstrument {
  /** The symbol the caller asked for; an alias such as VN30F1M keeps its name. */
  readonly symbol: string;
  readonly actualSymbol: string;
  readonly market: Market;
  readonly exchange: string;
  readonly kind: string;
  readonly sector: string | null;
  readonly currency: Currency;
  readonly priceScale: number;
}

interface OverviewInput {
  readonly symbol: string;
  readonly now: Date;
  /** Basket rows of a market, so peers share the market page's cache. */
  readonly readBasketRows: (market: InternationalMarket) => Promise<readonly MarketPageRow[]>;
}

/** Today's 15-minute bars of the symbol; `date` is null when the last daily bar is the one to show. */
interface SymbolSession {
  readonly date: string | null;
  readonly bars: readonly SessionBar[];
  readonly version: string;
}

type CorporateAction = SymbolOverviewResponse["corporateActions"][number];

const NO_SESSION: SymbolSession = { date: null, bars: [], version: "none" };

async function loadInstrument(db: Kysely<DB>, input: OverviewInput): Promise<OverviewInstrument> {
  const found = await findInstrument(db, input.symbol, input.now);
  if (found === undefined) throw new InstrumentNotFound(input.symbol);
  const { instrument, actualSymbol, market, currency } = found;
  const { sector } = await db
    .selectFrom("instruments")
    .select("sector")
    .where("symbol", "=", actualSymbol)
    .executeTakeFirstOrThrow();
  const { symbol, exchange, kind, priceScale } = instrument;
  return { symbol, actualSymbol, market, exchange, kind, sector, currency, priceScale };
}

async function loadCorporateActions(db: Kysely<DB>, symbol: string): Promise<CorporateAction[]> {
  const rows = await db
    .selectFrom("corporate_actions")
    .select([
      "kind",
      "ex_date",
      "payment_date",
      "cash_per_share",
      "cash_per_share_scale",
      "ratio_numerator",
      "ratio_denominator",
    ])
    .where("symbol", "=", symbol)
    .where("status", "<>", "conflict")
    .orderBy("ex_date", "desc")
    .orderBy("kind")
    .execute();
  return rows.map((row) => ({
    kind: row.kind,
    exDate: row.ex_date,
    paymentDate: row.payment_date,
    cashPerShare: row.cash_per_share,
    cashPerShareScale: row.cash_per_share_scale,
    ratioNumerator: row.ratio_numerator,
    ratioDenominator: row.ratio_denominator,
  }));
}

/** Hours of the running or next session of an international market, from its own calendar. */
async function loadSessionHours(
  db: Kysely<DB>,
  input: { readonly market: Market; readonly now: Date },
): Promise<SymbolOverviewResponse["sessionHours"]> {
  if (!isInternationalMarket(input.market)) return null;
  const row = await db
    .selectFrom("trading_calendar")
    .select(["date", "opens_at", "closes_at", "break_starts_at", "break_ends_at"])
    .where("market", "=", input.market)
    .where("is_trading_day", "=", true)
    .where("closes_at", ">", input.now)
    .orderBy("date")
    .limit(1)
    .executeTakeFirst();
  if (row === undefined || row.opens_at === null || row.closes_at === null) return null;
  return {
    date: row.date,
    opensAt: row.opens_at.toISOString(),
    closesAt: row.closes_at.toISOString(),
    breakStartsAt: row.break_starts_at?.toISOString() ?? null,
    breakEndsAt: row.break_ends_at?.toISOString() ?? null,
  };
}

async function loadSymbolSession(
  db: Kysely<DB>,
  input: { readonly instrument: OverviewInstrument; readonly now: Date },
): Promise<SymbolSession> {
  const { market, actualSymbol } = input.instrument;
  if (!isInternationalMarket(market)) return NO_SESSION;
  const session = await loadOpenSession(db, { market, now: input.now });
  const { bySymbol, latestStart } = await loadSessionBars(db, { symbols: [actualSymbol], market, session });
  if (session === null || latestStart === null) return NO_SESSION;
  return { date: session.date, bars: bySymbol.get(actualSymbol) ?? [], version: String(latestStart.getTime()) };
}

async function loadLatestDailyDate(db: Kysely<DB>, input: { readonly symbol: string; readonly to: string }): Promise<string | null> {
  const row = await db
    .selectFrom("ohlcv_1d")
    .select("date")
    .where("symbol", "=", input.symbol)
    .where("date", "<=", input.to)
    .orderBy("date", "desc")
    .limit(1)
    .executeTakeFirst();
  return row?.date ?? null;
}

function priceDivisorOf({ market, actualSymbol }: OverviewInstrument): number {
  return isInternationalMarket(market) ? quoteUnitsOf(actualSymbol).priceDivisor : VN_PRICE_DIVISOR;
}

function benchmarkOf(market: Market): string {
  return isInternationalMarket(market) ? INTERNATIONAL_MARKETS[market].benchmarkSymbol : VN_BENCHMARK;
}

interface FiguresInput {
  readonly instrument: OverviewInstrument;
  readonly today: string;
  readonly daily: readonly DailyBar[];
  readonly benchmark: readonly DailyBar[];
  readonly actions: readonly CorporateAction[];
  readonly session: SymbolSession;
}

type Stats = SymbolOverviewResponse["stats"];

function lastSplitOf(actions: readonly CorporateAction[], today: string): Stats["lastSplit"] {
  const split = actions.find((action) => action.kind === "split" && action.exDate <= today);
  if (split === undefined || split.ratioNumerator === null || split.ratioDenominator === null) return null;
  return { exDate: split.exDate, numerator: split.ratioNumerator, denominator: split.ratioDenominator };
}

/** Without any stored dividend we cannot tell a company that pays none from missing data, so no figure. */
function dividendYieldOf(input: FiguresInput, price: number | undefined): number | null {
  const { instrument, actions, today } = input;
  const dividends = actions.flatMap(({ kind, exDate, cashPerShare, cashPerShareScale }) =>
    kind === "cash_dividend" && cashPerShare !== null ? [{ exDate, cashPerShare, cashPerShareScale }] : [],
  );
  if (price === undefined || instrument.kind !== "stock" || dividends.length === 0) return null;
  return trailingDividendYieldPct({
    dividends,
    price,
    priceDivisor: priceDivisorOf(instrument),
    currencyMinorDigits: CURRENCY_MINOR_DIGITS[instrument.currency],
    asOf: today,
  });
}

/** Averages read closed sessions only: today's partial volume would pull them down. */
function averagesOf(input: FiguresInput): Pick<Stats, "avgVolume20" | "avgTradedValue20Minor"> {
  const { instrument, today, daily } = input;
  const closed = input.session.date === null ? daily : daily.filter((bar) => bar.date < today);
  const divisor = priceDivisorOf(instrument);
  return {
    avgVolume20: averageVolume(closed, AVERAGE_SESSIONS),
    avgTradedValue20Minor: KINDS_WITHOUT_TRADED_VALUE.has(instrument.kind)
      ? null
      : averageTradedValueMinor(closed, { sessions: AVERAGE_SESSIONS, divisor }),
  };
}

function yearRangeOf(history: readonly DailyBar[], today: string): Pick<Stats, "high52w" | "low52w"> {
  const range = range52w(history, today);
  return { high52w: range?.high ?? null, low52w: range?.low ?? null };
}

function dayFiguresOf(
  bar: DailyBar | null,
  session: SymbolSession,
): Pick<Stats, "dayHigh" | "dayLow" | "open" | "volume"> {
  if (bar === null) return { dayHigh: null, dayLow: null, open: null, volume: null };
  const hasPartialVolume = session.bars.some((entry) => entry.isPartialVolume);
  return { dayHigh: bar.high, dayLow: bar.low, open: bar.open, volume: hasPartialVolume ? null : bar.volume };
}

/** BR-204: every figure comes from stored bars and corporate actions, or is null. */
function computeFigures(
  input: FiguresInput,
): Pick<SymbolOverviewResponse, "sessionDate" | "inSession" | "returns" | "stats"> {
  const { instrument, today, daily, benchmark, session, actions } = input;
  const inSession = session.date !== null;
  const { bar, previousClose } = effectiveBar({
    daily,
    intraday: session.bars,
    sessionDate: session.date ?? today,
    inSession,
  });
  const history = bar === null ? [] : [...daily.filter((entry) => entry.date < bar.date), bar];
  const isBenchmark = instrument.actualSymbol === benchmarkOf(instrument.market);
  return {
    sessionDate: bar?.date ?? null,
    inSession,
    returns: periodReturns(history, today),
    stats: {
      ...yearRangeOf(history, today),
      ...dayFiguresOf(bar, session),
      previousClose,
      ...averagesOf(input),
      dividendYieldTtmPct: dividendYieldOf(input, bar?.close),
      lastSplit: lastSplitOf(actions, today),
      beta1y: isBenchmark ? null : beta({ asset: daily, benchmark, asOf: today }),
    },
  };
}

/** Same sector in the same basket, most traded first. VN symbols keep their own peers tab. */
async function loadPeers(instrument: OverviewInstrument, input: OverviewInput): Promise<MarketPageRow[]> {
  const { market, sector, actualSymbol } = instrument;
  if (!isInternationalMarket(market) || sector === null) return [];
  const rows = await input.readBasketRows(market);
  return rows
    .filter((row) => row.sector === sector && row.symbol !== actualSymbol)
    .sort((first, second) => (second.tradedValueMinor ?? -1) - (first.tradedValueMinor ?? -1))
    .slice(0, PEERS_COUNT);
}

/** Overview of one symbol (H7), cached until its next daily or 15-minute bar (H8). */
export async function loadSymbolOverview(
  deps: ReadThroughDeps & { readonly db: Kysely<DB> },
  input: OverviewInput,
): Promise<SymbolOverviewResponse> {
  const { db } = deps;
  const { now } = input;
  const instrument = await loadInstrument(db, input);
  const { actualSymbol, market, symbol, exchange, sector, currency, priceScale } = instrument;
  const today = tradingDateOf(now, MARKET_TIME_ZONE[market]);
  const [session, latestDaily] = await Promise.all([
    loadSymbolSession(db, { instrument, now }),
    loadLatestDailyDate(db, { symbol: actualSymbol, to: today }),
  ]);

  async function load(): Promise<SymbolOverviewResponse> {
    const [daily, benchmark, actions, sessionHours, peers] = await Promise.all([
      loadDailyBars(db, { symbol: actualSymbol, to: today }),
      loadDailyBars(db, { symbol: benchmarkOf(market), to: today }),
      loadCorporateActions(db, actualSymbol),
      loadSessionHours(db, { market, now }),
      loadPeers(instrument, input),
    ]);
    const figures = computeFigures({ instrument, today, daily, benchmark, actions, session });
    return { symbol, market, exchange, sector, currency, priceScale, sessionHours, ...figures, corporateActions: actions, peers };
  }

  return readThrough(deps, {
    key: `sym:ov:${symbol}:${latestDaily ?? "none"}:${session.version}`,
    ttlSeconds: OVERVIEW_TTL_SECONDS,
    schema: symbolOverviewResponseSchema,
    load,
  });
}
