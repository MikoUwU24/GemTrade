import {
  INTRADAY_TIMEFRAMES,
  type Bar,
  type Instrument,
  type InstrumentDetail,
  type Timeframe,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

export interface BarsRequest {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit: number;
}

export interface InstrumentSearch {
  readonly q: string;
  readonly limit: number;
}

type IntradayTimeframe = (typeof INTRADAY_TIMEFRAMES)[number];
type DailyTimeframe = Exclude<Timeframe, IntradayTimeframe>;
type AggregatedDailyTimeframe = Exclude<DailyTimeframe, "1D">;

const INTRADAY_SET = new Set<string>(INTRADAY_TIMEFRAMES);
const CONTINUOUS_FUTURES_ALIASES = new Set(["VN30F1M", "VN30F2M"]);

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

/** Resolves continuous futures aliases (`VN30F1M`, `VN30F2M`) via `continuous_futures` view. */
export async function resolveActualSymbol(db: Kysely<DB>, symbol: string): Promise<string> {
  if (!CONTINUOUS_FUTURES_ALIASES.has(symbol)) return symbol;
  const row = await db
    .selectFrom("continuous_futures")
    .select("symbol")
    .where("alias", "=", symbol)
    .executeTakeFirst();
  return row?.symbol ?? symbol;
}

export async function findInstrument(
  db: Kysely<DB>,
  symbol: string,
): Promise<{ readonly instrument: Instrument; readonly actualSymbol: string } | undefined> {
  const actualSymbol = await resolveActualSymbol(db, symbol);
  const row = await db
    .selectFrom("instruments")
    .select(["symbol", "exchange", "name", "kind", "price_scale as priceScale"])
    .where("symbol", "=", actualSymbol)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  return {
    instrument: { ...row, symbol },
    actualSymbol,
  };
}

export async function findInstrumentDetail(
  db: Kysely<DB>,
  symbol: string,
): Promise<InstrumentDetail | undefined> {
  const resolved = await findInstrument(db, symbol);
  if (resolved === undefined) return undefined;
  const { actualSymbol } = resolved;
  const instrument = { ...resolved.instrument, liveSymbol: actualSymbol };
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
    if (cw !== undefined) {
      return {
        ...instrument,
        cw: { ...cw, conversionRatio: Number(cw.conversionRatio) },
      };
    }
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
    if (future !== undefined) {
      return { ...instrument, future };
    }
  }
  return instrument;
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

export async function loadBars(db: Kysely<DB>, request: BarsRequest): Promise<Bar[]> {
  const { tf } = request;
  if (isIntradayTimeframe(tf)) return loadIntradayBars(db, { ...request, tf });
  if (tf === "1D") return loadDailyBars(db, request);
  return loadBucketedBars(db, { ...request, tf });
}
