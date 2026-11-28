import type { DB } from "@gemtrade/db";
import type { TradableInstrument } from "@gemtrade/trading-core";
import type { Kysely } from "kysely";

export async function loadTradableInstrument(
  db: Kysely<DB>,
  symbol: string,
): Promise<TradableInstrument | undefined> {
  const row = await db
    .selectFrom("instruments")
    .select(["symbol", "kind", "exchange", "status"])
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
  };
}
