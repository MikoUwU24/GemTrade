import {
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  MARKET_TIME_ZONE,
  type MarketPageRow,
  marketPageRowSchema,
  periodReturnsSchema,
  quoteUnitsOf,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  applyFx,
  changePctOf,
  type DailyBar,
  effectiveBar,
  fxQuote,
  type FxRates,
  notionalMinorUnits,
  periodReturns,
  type RuleSet,
  tradingDateOf,
  tsePriceBand,
} from "@gemtrade/trading-core";
import { type Kysely, sql } from "kysely";
import { z } from "zod";

import { loadLatestFxRateMap } from "../trading/international-account.js";
import {
  loadLatestBarStart,
  loadOpenSession,
  loadSessionBars,
  type OpenSession,
  type SessionBar,
  type SessionBars,
} from "./session-bars.js";

/** The two latest daily bars are enough for a close and the close before it. */
const DAILY_BARS_PER_SYMBOL = 2;
/** Bounds the hypertable scan; a symbol silent for longer shows no price. */
const DAILY_LOOKBACK_DAYS = 60;

export const basketSnapshotSchema = z.object({
  sessionDate: z.iso.date().nullable(),
  inSession: z.boolean(),
  index: z
    .object({ symbol: z.string(), close: z.int().nullable(), priceScale: z.int(), returns: periodReturnsSchema })
    .nullable(),
  rows: z.array(marketPageRowSchema),
});
export type BasketSnapshot = z.infer<typeof basketSnapshotSchema>;

export interface MarketMoment {
  readonly market: InternationalMarket;
  readonly now: Date;
}

interface BasketDailyRow extends Omit<DailyBar, "date"> {
  readonly symbol: string;
  readonly name: string | null;
  readonly sector: string | null;
  readonly priceScale: number;
  /** Null when the symbol has no bar in the lookback; the prices are then null too. */
  readonly date: string | null;
}

interface BasketMember {
  readonly symbol: string;
  readonly name: string | null;
  readonly sector: string | null;
  readonly priceScale: number;
  readonly daily: readonly DailyBar[];
}

function groupMembers(rows: readonly BasketDailyRow[]): BasketMember[] {
  const members = new Map<string, BasketMember & { readonly daily: DailyBar[] }>();
  for (const { symbol, name, sector, priceScale, date, ...prices } of rows) {
    const member = members.get(symbol) ?? { symbol, name, sector, priceScale, daily: [] };
    members.set(symbol, member);
    if (date !== null) member.daily.push({ date, ...prices });
  }
  return [...members.values()];
}

async function loadMembers(db: Kysely<DB>, { market, now }: MarketMoment): Promise<BasketMember[]> {
  const today = tradingDateOf(now, MARKET_TIME_ZONE[market]);
  const { rows } = await sql<BasketDailyRow>`
    SELECT i.symbol, i.name, i.sector, i.price_scale AS "priceScale",
           d.date, d.open, d.high, d.low, d.close, d.volume
    FROM instrument_groups g
    JOIN instruments i ON i.symbol = g.symbol AND i.status = 'listed'
    LEFT JOIN LATERAL (
      SELECT date, open, high, low, close, volume
      FROM ohlcv_1d
      WHERE symbol = i.symbol AND date > ${today}::date - ${DAILY_LOOKBACK_DAYS}::int AND date <= ${today}::date
      ORDER BY date DESC
      LIMIT ${DAILY_BARS_PER_SYMBOL}
    ) d ON true
    WHERE g.code = ${INTERNATIONAL_MARKETS[market].universeGroup}
    ORDER BY i.symbol, d.date
  `.execute(db);
  return groupMembers(rows);
}

async function loadLatestDailyDate(db: Kysely<DB>, { market, now }: MarketMoment): Promise<string | null> {
  const today = tradingDateOf(now, MARKET_TIME_ZONE[market]);
  const { rows } = await sql<{ readonly date: string | null }>`
    SELECT max(d.date) AS date
    FROM instrument_groups g
    JOIN LATERAL (
      SELECT date FROM ohlcv_1d
      WHERE symbol = g.symbol AND date > ${today}::date - ${DAILY_LOOKBACK_DAYS}::int AND date <= ${today}::date
      ORDER BY date DESC
      LIMIT 1
    ) d ON true
    WHERE g.code = ${INTERNATIONAL_MARKETS[market].universeGroup}
  `.execute(db);
  return rows[0]?.date ?? null;
}

/** Which bars a market page is built from; it names the cache entry, so a new bar is a new entry (H8). */
export interface BasketVersion {
  readonly market: InternationalMarket;
  /** Set once today's first 15-minute bar is stored; until then the page shows the previous session. */
  readonly liveSession: OpenSession | null;
  readonly sessionDate: string | null;
  readonly cacheKey: string;
}

export async function loadBasketVersion(db: Kysely<DB>, moment: MarketMoment): Promise<BasketVersion> {
  const { market } = moment;
  const [session, latestDaily] = await Promise.all([loadOpenSession(db, moment), loadLatestDailyDate(db, moment)]);
  const latestStart = await loadLatestBarStart(db, { market, session });
  const liveSession = latestStart === null ? null : session;
  const sessionDate = liveSession?.date ?? latestDaily;
  const barVersion = latestStart === null ? "none" : String(latestStart.getTime());
  return { market, liveSession, sessionDate, cacheKey: `mkt:ov:${market}:${sessionDate ?? "none"}:${barVersion}` };
}

interface RowContext {
  readonly version: BasketVersion;
  readonly sessionBars: SessionBars;
  readonly rules: RuleSet;
  readonly rates: ReadonlyMap<keyof FxRates, string>;
}

/** Only a market with a daily price-limit table (TSE) has limit-up and limit-down symbols. */
function limitOf(
  prices: { readonly close: number; readonly previousClose: number | null },
  { version, rules }: RowContext,
): MarketPageRow["limit"] {
  const { close, previousClose } = prices;
  if (version.market === "us" || previousClose === null) return null;
  const marketRules = rules.intl[version.market].rules;
  if (marketRules.priceLimits === null) return null;
  const band = tsePriceBand(previousClose, marketRules);
  if (close >= band.ceiling) return "up";
  return close <= band.floor ? "down" : null;
}

/**
 * IEX bars hold a small share of the US volume: the page hides that volume, and traded value, which
 * ranks movers and sizes the heatmap, scales it by the same factor order matching uses.
 */
function sessionVolume(
  bar: DailyBar,
  intraday: readonly SessionBar[],
  rules: RuleSet,
): { readonly shown: number | null; readonly forValue: number } {
  const isPartial = intraday.some((entry) => entry.isPartialVolume);
  return isPartial
    ? { shown: null, forValue: bar.volume * rules.us.iexVolumeFactor }
    : { shown: bar.volume, forValue: bar.volume };
}

/**
 * Traded value in the market's currency: the floor, the ranking and the heatmap compare symbols, so
 * a line quoted in USD or EUR on the LSE is converted. Without the rates it has no value to rank.
 */
function tradedValueOf(
  trade: { readonly symbol: string; readonly volume: number; readonly close: number },
  { version, rates }: RowContext,
): number | null {
  const { currency: from, priceDivisor } = quoteUnitsOf(trade.symbol);
  const value = notionalMinorUnits({ quantity: trade.volume, price: trade.close, divisor: priceDivisor, rounding: "down" });
  const to = INTERNATIONAL_MARKETS[version.market].currency;
  if (from === to) return value;
  const [EURUSD, GBPUSD, USDJPY] = [rates.get("EURUSD"), rates.get("GBPUSD"), rates.get("USDJPY")];
  if (EURUSD === undefined || GBPUSD === undefined || USDJPY === undefined) return null;
  return applyFx({ amountFromMinor: value, from, to, rate: fxQuote(from, to, { EURUSD, GBPUSD, USDJPY }), spreadBps: 0 });
}

const NO_SESSION_FIGURES = {
  previousClose: null,
  change: null,
  changePct: null,
  volume: null,
  tradedValueMinor: null,
  limit: null,
} as const;

function toRow(member: BasketMember, context: RowContext): MarketPageRow {
  const { version, sessionBars, rules } = context;
  const { symbol, name, sector, priceScale, daily } = member;
  const inSession = version.liveSession !== null;
  const intraday = sessionBars.bySymbol.get(symbol) ?? [];
  const { bar, previousClose } = effectiveBar({ daily, intraday, sessionDate: version.sessionDate ?? "", inSession });
  const base = { symbol, name, sector, priceScale, freshness: null };
  if (bar === null) return { ...base, price: null, ...NO_SESSION_FIGURES };
  // A symbol without a bar on the shown session keeps its last price but has no change or value to rank.
  if (bar.date !== version.sessionDate) return { ...base, price: bar.close, ...NO_SESSION_FIGURES };
  const volume = sessionVolume(bar, intraday, rules);
  return {
    ...base,
    price: bar.close,
    previousClose,
    change: previousClose === null ? null : bar.close - previousClose,
    changePct: changePctOf({ price: bar.close, previousClose }),
    volume: volume.shown,
    tradedValueMinor: tradedValueOf({ symbol, volume: volume.forValue, close: bar.close }, context),
    limit: limitOf({ close: bar.close, previousClose }, context),
  };
}

export async function loadDailyBars(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly to: string },
): Promise<DailyBar[]> {
  return db
    .selectFrom("ohlcv_1d")
    .select(["date", "open", "high", "low", "close", "volume"])
    .where("symbol", "=", input.symbol)
    .where("date", "<=", input.to)
    .orderBy("date")
    .execute();
}

async function loadIndex(db: Kysely<DB>, { market, now }: MarketMoment): Promise<BasketSnapshot["index"]> {
  const { benchmarkSymbol, priceScale } = INTERNATIONAL_MARKETS[market];
  const today = tradingDateOf(now, MARKET_TIME_ZONE[market]);
  const bars = await loadDailyBars(db, { symbol: benchmarkSymbol, to: today });
  const last = bars.at(-1);
  if (last === undefined) return null;
  return { symbol: benchmarkSymbol, close: last.close, priceScale, returns: periodReturns(bars, today) };
}

/** Every basket row and the index of a market page, before sorting and filtering (BR-201, BR-206). */
export async function loadBasketSnapshot(
  db: Kysely<DB>,
  input: { readonly version: BasketVersion; readonly now: Date; readonly rules: RuleSet },
): Promise<BasketSnapshot> {
  const { version, now, rules } = input;
  const { market, liveSession, sessionDate } = version;
  const [members, index] = await Promise.all([loadMembers(db, { market, now }), loadIndex(db, { market, now })]);
  const symbols = members.map((member) => member.symbol);
  const needsRates = symbols.some((symbol) => quoteUnitsOf(symbol).currency !== INTERNATIONAL_MARKETS[market].currency);
  const [sessionBars, rates] = await Promise.all([
    loadSessionBars(db, { symbols, market, session: liveSession }),
    needsRates ? loadLatestFxRateMap(db) : new Map<keyof FxRates, string>(),
  ]);
  const rows = members.map((member) => toRow(member, { version, sessionBars, rules, rates }));
  return { sessionDate, inSession: liveSession !== null, index, rows };
}
