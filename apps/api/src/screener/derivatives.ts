import type {
  DerivativeMoneyness,
  DerivativeScreenQuery,
  DerivativeScreenResult,
  DerivativeScreenRow,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type Kysely, type RawBuilder, sql } from "kysely";

import { assertVnInstrument, findInstrumentMarket } from "../market/guards.js";

const DECIMAL_BASE = 10;
const LAST_TRADING_DATE_COLUMN = "future_details.last_trading_date" as const;

type CwQuery = Extract<DerivativeScreenQuery, { readonly kind: "cw" }>;
type FutureQuery = Extract<DerivativeScreenQuery, { readonly kind: "future" }>;

interface RawCwRow {
  readonly symbol: string;
  readonly underlying: string;
  readonly maturity_date: string;
  readonly exercise_price: number;
  readonly conversion_ratio: string;
  readonly cw_price_scale: number;
  readonly underlying_price_scale: number;
  readonly underlying_raw_close: number | null;
}

function scalePrice(raw: number, priceScale: number): number {
  return raw / DECIMAL_BASE ** priceScale;
}

function classifyMoneyness(
  underlyingPrice: number | null,
  exercisePrice: number,
): DerivativeMoneyness | null {
  if (underlyingPrice === null) return null;
  if (underlyingPrice > exercisePrice) return "itm";
  if (underlyingPrice === exercisePrice) return "atm";
  return "otm";
}

function mapCwRow(raw: RawCwRow): DerivativeScreenRow {
  const exercisePrice = scalePrice(raw.exercise_price, raw.cw_price_scale);
  const underlyingPrice =
    raw.underlying_raw_close === null
      ? null
      : scalePrice(raw.underlying_raw_close, raw.underlying_price_scale);

  return {
    symbol: raw.symbol,
    underlying: raw.underlying,
    maturityDate: raw.maturity_date,
    exercisePrice,
    conversionRatio: Number(raw.conversion_ratio),
    underlyingPrice,
    moneyness: classifyMoneyness(underlyingPrice, exercisePrice),
  };
}

function buildCwWhereClauses(query: CwQuery, today: string): RawBuilder<unknown> {
  const predicates: RawBuilder<unknown>[] = [sql`cw.last_trading_date >= ${today}`];
  if (query.underlying !== undefined) {
    predicates.push(sql`cw.underlying = ${query.underlying}`);
  }
  if (query.maturityFrom !== undefined) {
    predicates.push(sql`cw.maturity_date >= ${query.maturityFrom}`);
  }
  if (query.maturityTo !== undefined) {
    predicates.push(sql`cw.maturity_date <= ${query.maturityTo}`);
  }
  return sql.join(predicates, sql` AND `);
}

async function runCwScreen(
  db: Kysely<DB>,
  query: CwQuery,
  today: string,
): Promise<DerivativeScreenResult> {
  const whereClause = buildCwWhereClauses(query, today);

  const result = await sql<RawCwRow>`
    SELECT
      cw.symbol,
      cw.underlying,
      cw.maturity_date,
      cw.exercise_price,
      cw.conversion_ratio,
      cw_inst.price_scale AS cw_price_scale,
      underlying_inst.price_scale AS underlying_price_scale,
      -- latest_prices stops moving when the realtime pipeline is down; never prefer it over a newer daily bar.
      CASE
        WHEN lp.close IS NOT NULL
         AND (eod.date IS NULL OR (lp.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= eod.date)
          THEN lp.close
        ELSE eod.close
      END AS underlying_raw_close
    FROM public.cw_details cw
    INNER JOIN public.instruments cw_inst ON cw_inst.symbol = cw.symbol AND cw_inst.market = 'vn'
    INNER JOIN public.instruments underlying_inst ON underlying_inst.symbol = cw.underlying AND underlying_inst.market = 'vn'
    LEFT JOIN public.latest_prices lp ON lp.symbol = cw.underlying
    LEFT JOIN LATERAL (
      SELECT o.close, o.date
      FROM public.ohlcv_1d o
      WHERE o.symbol = cw.underlying
      ORDER BY o.date DESC
      LIMIT 1
    ) eod ON true
    WHERE ${whereClause}
    ORDER BY cw.maturity_date ASC, cw.symbol ASC
  `.execute(db);

  const mapped = result.rows.map((row) => mapCwRow(row));
  const rows =
    query.moneyness === undefined
      ? mapped
      : mapped.filter((row) => row.moneyness === query.moneyness);

  return { rows };
}

async function runFutureScreen(
  db: Kysely<DB>,
  query: FutureQuery,
  today: string,
): Promise<DerivativeScreenResult> {
  let builder = db
    .selectFrom("future_details")
    .innerJoin("instruments", "instruments.symbol", "future_details.symbol")
    .innerJoin("instruments as underlying", "underlying.symbol", "future_details.underlying_index")
    .select(["future_details.symbol", "future_details.underlying_index", LAST_TRADING_DATE_COLUMN])
    .where("instruments.market", "=", "vn")
    .where("underlying.market", "=", "vn")
    .where(LAST_TRADING_DATE_COLUMN, ">=", today);

  if (query.underlying !== undefined) {
    builder = builder.where("future_details.underlying_index", "=", query.underlying);
  }
  if (query.maturityFrom !== undefined) {
    builder = builder.where(LAST_TRADING_DATE_COLUMN, ">=", query.maturityFrom);
  }
  if (query.maturityTo !== undefined) {
    builder = builder.where(LAST_TRADING_DATE_COLUMN, "<=", query.maturityTo);
  }

  const rawRows = await builder
    .orderBy(LAST_TRADING_DATE_COLUMN, "asc")
    .orderBy("future_details.symbol", "asc")
    .execute();

  return {
    rows: rawRows.map((row) => ({
      symbol: row.symbol,
      underlying: row.underlying_index,
      maturityDate: row.last_trading_date,
      exercisePrice: null,
      conversionRatio: null,
      underlyingPrice: null,
      moneyness: null,
    })),
  };
}

export async function runDerivativeScreen(
  db: Kysely<DB>,
  query: DerivativeScreenQuery,
  today: string,
): Promise<DerivativeScreenResult> {
  if (query.underlying !== undefined) {
    const underlying = await findInstrumentMarket(db, query.underlying);
    if (underlying !== undefined) assertVnInstrument(underlying);
  }
  if (query.kind === "cw") {
    return runCwScreen(db, query, today);
  }
  return runFutureScreen(db, query, today);
}
