import {
  INTRADAY_TIMEFRAMES,
  currencySchema,
  isInternationalMarket,
  marketSchema,
  type Bar,
  type Currency,
  type Instrument,
  type InstrumentDetail,
  type Market,
  type PriceClass,
  type Timeframe,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import { resolveFuturesAlias } from "@gemtrade/trading-store";
import { type Kysely, sql } from "kysely";

import { ProblemError } from "../problem.js";

const HTTP_UNPROCESSABLE = 422;

export interface BarsRequest {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit: number;
  readonly market?: Market | undefined;
  readonly priceClass?: PriceClass | undefined;
}

export interface InstrumentSearch {
  readonly q: string;
  readonly limit: number;
}

type IntradayTimeframe = (typeof INTRADAY_TIMEFRAMES)[number];
type DailyTimeframe = Exclude<Timeframe, IntradayTimeframe>;
type AggregatedDailyTimeframe = Exclude<DailyTimeframe, "1D">;

const INTRADAY_SET = new Set<string>(INTRADAY_TIMEFRAMES);

// time_bucket('1 week') is Monday-aligned (default origin 2000-01-03); '1 month' starts on the 1st.
const BUCKET_INTERVALS: Record<AggregatedDailyTimeframe, string> = {
  "1W": "1 week",
  "1M": "1 month",
};

const INTRADAY_TABLES: Record<IntradayTimeframe, "ohlcv_1m" | "ohlcv_5m" | "ohlcv_15m" | "ohlcv_1h"> = {
  "1m": "ohlcv_1m",
  "5m": "ohlcv_5m",
  "15m": "ohlcv_15m",
  "1h": "ohlcv_1h",
};

export function isIntradayTimeframe(tf: Timeframe): tf is IntradayTimeframe {
  return INTRADAY_SET.has(tf);
}

/**
 * Resolves continuous futures aliases (`VN30F1M`, `VN30F2M`) on the app clock's VN trading date,
 * not the database's `now()`, so market routes roll on the same day as order placement.
 */
export async function resolveActualSymbol(db: Kysely<DB>, symbol: string, now: Date): Promise<string> {
  const resolved = await resolveFuturesAlias(db, { symbol, tradingDate: tradingDateOf(now) });
  return resolved?.contract ?? symbol;
}

export interface FoundInstrument {
  readonly instrument: Instrument;
  readonly actualSymbol: string;
  readonly market: Market;
  readonly currency: Currency;
}

export async function findInstrument(
  db: Kysely<DB>,
  symbol: string,
  now: Date,
): Promise<FoundInstrument | undefined> {
  const actualSymbol = await resolveActualSymbol(db, symbol, now);
  const row = await db
    .selectFrom("instruments")
    .select(["symbol", "exchange", "name", "kind", "price_scale as priceScale", "market", "currency"])
    .where("symbol", "=", actualSymbol)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  return {
    instrument: {
      symbol,
      exchange: row.exchange,
      name: row.name,
      kind: row.kind,
      priceScale: row.priceScale,
    },
    actualSymbol,
    market: marketSchema.parse(row.market),
    currency: currencySchema.parse(row.currency),
  };
}

/**
 * Price class of an international symbol: only US symbols of the `US_REALTIME` basket stream live;
 * every other US symbol and every XETRA/LSE/Paris/TSE symbol is a 15-minute delayed Yahoo feed.
 * VN symbols have no price class.
 */
export async function resolvePriceClass(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly market: Market },
): Promise<PriceClass | undefined> {
  if (!isInternationalMarket(input.market)) return undefined;
  if (input.market !== "us") return "delayed";
  return resolveUsPriceClass(db, input.symbol);
}

async function resolveUsPriceClass(db: Kysely<DB>, symbol: string): Promise<PriceClass> {
  const row = await db
    .selectFrom("instrument_groups")
    .select("symbol")
    .where("code", "=", "US_REALTIME")
    .where("symbol", "=", symbol)
    .executeTakeFirst();
  return row === undefined ? "delayed" : "realtime";
}

async function attachDerivativeDetail(
  db: Kysely<DB>,
  actualSymbol: string,
  instrument: InstrumentDetail,
): Promise<InstrumentDetail> {
  if (instrument.kind === "cw") {
    const cw = await db
      .selectFrom("cw_details")
      .select([
        "underlying",
        "issuer",
        "exercise_price as exercisePrice",
        "conversion_ratio as conversionRatio",
        "maturity_date as maturityDate",
        "last_trading_date as lastTradingDate",
      ])
      .where("symbol", "=", actualSymbol)
      .executeTakeFirst();
    return cw === undefined ? instrument : { ...instrument, cw: { ...cw, conversionRatio: Number(cw.conversionRatio) } };
  }
  if (instrument.kind === "future") {
    const future = await db
      .selectFrom("future_details")
      .select([
        "underlying_index as underlyingIndex",
        "contract_month as contractMonth",
        "last_trading_date as lastTradingDate",
        "multiplier",
      ])
      .where("symbol", "=", actualSymbol)
      .executeTakeFirst();
    return future === undefined ? instrument : { ...instrument, future };
  }
  return instrument;
}

export async function findInstrumentDetail(
  db: Kysely<DB>,
  symbol: string,
  now: Date,
): Promise<InstrumentDetail | undefined> {
  const resolved = await findInstrument(db, symbol, now);
  if (resolved === undefined) return undefined;
  const { actualSymbol, market, currency } = resolved;
  const priceClass = await resolvePriceClass(db, { symbol: actualSymbol, market });
  const instrument: InstrumentDetail = {
    ...resolved.instrument,
    liveSymbol: actualSymbol,
    market,
    currency,
    ...(priceClass === undefined ? {} : { priceClass }),
  };
  return attachDerivativeDetail(db, actualSymbol, instrument);
}

function escapeLikePattern(text: string): string {
  return text.replaceAll(/[\\%_]/g, String.raw`\$&`);
}

export async function searchInstruments(
  db: Kysely<DB>,
  { q, limit }: InstrumentSearch,
): Promise<Instrument[]> {
  const symbol = q.toUpperCase();
  const escaped = escapeLikePattern(q);
  return db
    .selectFrom("instruments")
    .select(["symbol", "exchange", "name", "kind", "price_scale as priceScale"])
    .where("status", "=", "listed")
    .where((eb) =>
      eb.or([
        eb("symbol", "like", `${escapeLikePattern(symbol)}%`),
        eb("name", "ilike", `%${escaped}%`),
      ]),
    )
    .orderBy(sql`symbol = ${symbol}`, "desc")
    .orderBy("symbol")
    .limit(limit)
    .execute();
}

async function loadDailyBars(db: Kysely<DB>, { symbol, from, to, limit }: BarsRequest): Promise<Bar[]> {
  const newestFirst = await db
    .selectFrom("ohlcv_1d")
    .select(["date as time", "open", "high", "low", "close", "volume"])
    .where("symbol", "=", symbol)
    .$if(from !== undefined, (query) => query.where("date", ">=", from as string))
    .$if(to !== undefined, (query) => query.where("date", "<=", to as string))
    .orderBy("date", "desc")
    .limit(limit)
    .execute();
  return newestFirst.toReversed();
}

async function loadBucketedBars(
  db: Kysely<DB>,
  request: BarsRequest & { readonly tf: AggregatedDailyTimeframe },
): Promise<Bar[]> {
  const { symbol, tf, from, to, limit } = request;
  const interval = BUCKET_INTERVALS[tf];
  // sum(bigint) is numeric (parsed as string); cast back so the pool's bigint parser yields a number.
  const { rows } = await sql<Bar>`
    SELECT time_bucket(${interval}::interval, date) AS time,
           first(open, date) AS open,
           max(high) AS high,
           min(low) AS low,
           last(close, date) AS close,
           sum(volume)::bigint AS volume
    FROM ohlcv_1d
    WHERE symbol = ${symbol}
      AND (${from ?? null}::date IS NULL OR date >= ${from ?? null}::date)
      AND (${to ?? null}::date IS NULL OR date <= ${to ?? null}::date)
    GROUP BY 1
    ORDER BY 1 DESC
    LIMIT ${limit}
  `.execute(db);
  return rows.toReversed();
}

interface IntradayRow {
  readonly ts: Date | null;
  readonly open: number | null;
  readonly high: number | null;
  readonly low: number | null;
  readonly close: number | null;
  readonly volume: number | null;
}

function mapIntradayRows(rows: readonly IntradayRow[]): Bar[] {
  return rows.toReversed().flatMap((row) => {
    if (
      row.ts === null ||
      row.open === null ||
      row.high === null ||
      row.low === null ||
      row.close === null ||
      row.volume === null
    ) {
      return [];
    }
    return [
      {
        time: String(row.ts.getTime()),
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
      },
    ];
  });
}

async function loadIntradayBars(
  db: Kysely<DB>,
  request: BarsRequest & { readonly tf: IntradayTimeframe },
): Promise<Bar[]> {
  const { symbol, tf, from, to, limit } = request;
  const tableName = INTRADAY_TABLES[tf];
  const fromDate = from === undefined ? null : new Date(Number(from));
  const toDate = to === undefined ? null : new Date(Number(to));
  const rows = await db
    .selectFrom(tableName)
    .select(["ts", "open", "high", "low", "close", "volume"])
    .where("symbol", "=", symbol)
    .$if(fromDate !== null, (query) => query.where("ts", ">=", fromDate as Date))
    .$if(toDate !== null, (query) => query.where("ts", "<=", toDate as Date))
    .orderBy("ts", "desc")
    .limit(limit)
    .execute();
  return mapIntradayRows(rows);
}

async function loadDelayed15mBars(db: Kysely<DB>, request: BarsRequest): Promise<Bar[]> {
  const { symbol, from, to, limit } = request;
  const fromDate = from === undefined ? null : new Date(Number(from));
  const toDate = to === undefined ? null : new Date(Number(to));
  const rows = await db
    .selectFrom("ohlcv_15m_delayed")
    .select(["ts", "open", "high", "low", "close", "volume"])
    .where("symbol", "=", symbol)
    .$if(fromDate !== null, (query) => query.where("ts", ">=", fromDate as Date))
    .$if(toDate !== null, (query) => query.where("ts", "<=", toDate as Date))
    .orderBy("ts", "desc")
    .limit(limit)
    .execute();
  return mapIntradayRows(rows);
}

async function loadDelayed1hBars(db: Kysely<DB>, request: BarsRequest): Promise<Bar[]> {
  const { symbol, from, to, limit } = request;
  const fromDate = from === undefined ? null : new Date(Number(from));
  const toDate = to === undefined ? null : new Date(Number(to));
  const { rows } = await sql<IntradayRow>`
    SELECT time_bucket('1 hour'::interval, ts) AS ts,
           first(open, ts) AS open,
           max(high) AS high,
           min(low) AS low,
           last(close, ts) AS close,
           sum(volume)::bigint AS volume
    FROM ohlcv_15m_delayed
    WHERE symbol = ${symbol}
      AND (${fromDate}::timestamptz IS NULL OR ts >= ${fromDate}::timestamptz)
      AND (${toDate}::timestamptz IS NULL OR ts <= ${toDate}::timestamptz)
    GROUP BY 1
    ORDER BY 1 DESC
    LIMIT ${limit}
  `.execute(db);
  return mapIntradayRows(rows);
}

async function loadDelayedIntradayBars(
  db: Kysely<DB>,
  request: BarsRequest & { readonly tf: IntradayTimeframe },
): Promise<Bar[]> {
  if (request.tf === "1m" || request.tf === "5m") {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "INSTRUMENT_MARKET_UNSUPPORTED",
      `Delayed instrument ${request.symbol} does not support ${request.tf} bars; use 15m or higher.`,
    );
  }
  return request.tf === "15m" ? loadDelayed15mBars(db, request) : loadDelayed1hBars(db, request);
}

export async function loadBars(db: Kysely<DB>, request: BarsRequest): Promise<Bar[]> {
  const { tf, market, priceClass } = request;
  if (isIntradayTimeframe(tf)) {
    if (market !== undefined && isInternationalMarket(market) && priceClass === "delayed") {
      return loadDelayedIntradayBars(db, { ...request, tf });
    }
    return loadIntradayBars(db, { ...request, tf });
  }
  if (tf === "1D") return loadDailyBars(db, request);
  return loadBucketedBars(db, { ...request, tf });
}
