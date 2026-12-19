import type { Market } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { TradableInstrument } from "@gemtrade/trading-core";
import type { Kysely } from "kysely";

export type LoadedInstrument = TradableInstrument & {
  readonly market: Market;
  readonly priceScale: number;
  /** French financial transaction tax flag (BR-181); false outside Paris. */
  readonly ftt: boolean;
};

export async function loadTradableInstrument(
  db: Kysely<DB>,
  symbol: string,
): Promise<LoadedInstrument | undefined> {
  const row = await db
    .selectFrom("instruments")
    .select(["symbol", "kind", "exchange", "status", "market", "price_scale", "ftt"])
    .where("symbol", "=", symbol)
    .executeTakeFirst();
  if (row === undefined) {
    return undefined;
  }
  return {
    symbol: row.symbol,
    kind: row.kind as TradableInstrument["kind"],
    exchange: row.exchange as TradableInstrument["exchange"],
    status: row.status as TradableInstrument["status"],
    market: row.market as Market,
    priceScale: row.price_scale,
    ftt: row.ftt,
  };
}

export async function loadLastTradingDate(db: Kysely<DB>, symbol: string): Promise<string | null> {
  const cw = await db
    .selectFrom("cw_details")
    .select("last_trading_date")
    .where("symbol", "=", symbol)
    .executeTakeFirst();
  if (cw !== undefined) {
    return cw.last_trading_date;
  }
  const fut = await db
    .selectFrom("future_details")
    .select("last_trading_date")
    .where("symbol", "=", symbol)
    .executeTakeFirst();
  return fut?.last_trading_date ?? null;
}
