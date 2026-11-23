import type { Bar, Instrument, Timeframe } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

export interface BarsRequest {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly to?: string | undefined;
  readonly limit: number;
}

export interface InstrumentSearch {
  readonly q: string;
  readonly limit: number;
}

type AggregatedTimeframe = Exclude<Timeframe, "1D">;

// time_bucket('1 week') is Monday-aligned (default origin 2000-01-03); '1 month' starts on the 1st.
const BUCKET_INTERVALS: Record<AggregatedTimeframe, string> = {
  "1W": "1 week",
  "1M": "1 month",
};

export async function findInstrument(
  db: Kysely<DB>,
  symbol: string,
): Promise<Instrument | undefined> {
  return db
    .selectFrom("instruments")
    .select(["symbol", "exchange", "name", "kind", "price_scale as priceScale"])
    .where("symbol", "=", symbol)
    .executeTakeFirst();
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

async function loadDailyBars(db: Kysely<DB>, { symbol, to, limit }: BarsRequest): Promise<Bar[]> {
  const newestFirst = await db
    .selectFrom("ohlcv_1d")
    .select(["date as time", "open", "high", "low", "close", "volume"])
    .where("symbol", "=", symbol)
    .$if(to !== undefined, (query) => query.where("date", "<=", to as string))
    .orderBy("date", "desc")
    .limit(limit)
    .execute();
  return newestFirst.toReversed();
}

async function loadBucketedBars(
  db: Kysely<DB>,
  request: BarsRequest & { readonly tf: AggregatedTimeframe },
): Promise<Bar[]> {
  const { symbol, tf, to, limit } = request;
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
      AND (${to ?? null}::date IS NULL OR date <= ${to ?? null}::date)
    GROUP BY 1
    ORDER BY 1 DESC
    LIMIT ${limit}
  `.execute(db);
  return rows.toReversed();
}

export async function loadBars(db: Kysely<DB>, request: BarsRequest): Promise<Bar[]> {
  const { tf } = request;
  if (tf === "1D") return loadDailyBars(db, request);
  return loadBucketedBars(db, { ...request, tf });
}
