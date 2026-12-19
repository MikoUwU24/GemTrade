import type { IntlRuleParams } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type PriceBand, tsePriceBand } from "@gemtrade/trading-core";
import type { Kysely, Transaction } from "kysely";

export interface TseBand extends PriceBand {
  readonly ref: number;
}

async function loadPreviousClose(
  db: Kysely<DB> | Transaction<DB>,
  input: { readonly symbol: string; readonly tradingDate: string },
): Promise<number | null> {
  const row = await db
    .selectFrom("ohlcv_1d")
    .select("close")
    .where("symbol", "=", input.symbol)
    .where("date", "<", input.tradingDate)
    .orderBy("date", "desc")
    .limit(1)
    .executeTakeFirst();
  return row === undefined || row.close <= 0 ? null : row.close;
}

/**
 * TSE daily band (D9): reference = the last `ohlcv_1d` close before `tradingDate`, so acceptance (API)
 * and matching (worker) agree on the same ceiling and floor; null when the symbol has no close yet.
 */
export async function loadTsePriceBand(
  db: Kysely<DB> | Transaction<DB>,
  input: { readonly symbol: string; readonly tradingDate: string; readonly rules: IntlRuleParams },
): Promise<TseBand | null> {
  const ref = await loadPreviousClose(db, input);
  if (ref === null) return null;
  return { ref, ...tsePriceBand(ref, input.rules) };
}
