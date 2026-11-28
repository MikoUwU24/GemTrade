import type { DB } from "@gemtrade/db";
import {
  computePriceLimits,
  instrumentRules,
  type PriceLimits,
  type RuleSet,
  type TradableInstrument,
} from "@gemtrade/trading-core";
import type { Kysely } from "kysely";

export async function loadPriceLimits(
  db: Kysely<DB>,
  input: {
    readonly instrument: TradableInstrument;
    readonly tradingDate: string;
    readonly rules: RuleSet;
  },
): Promise<PriceLimits | null> {
  const { instrument, tradingDate, rules } = input;
  const reference = await db
    .selectFrom("reference_prices")
    .select(["ref", "ceil", "floor"])
    .where("symbol", "=", instrument.symbol)
    .where("trading_date", "=", tradingDate)
    .executeTakeFirst();

  if (reference !== undefined) {
    return { ref: reference.ref, ceil: reference.ceil, floor: reference.floor };
  }

  if (instrument.kind !== "stock" && instrument.kind !== "etf") {
    return null;
  }

  const previousBar = await db
    .selectFrom("ohlcv_1d")
    .select("close")
    .where("symbol", "=", instrument.symbol)
    .where("date", "<", tradingDate)
    .orderBy("date", "desc")
    .limit(1)
    .executeTakeFirst();

  if (previousBar === undefined) {
    return null;
  }

  const { bandBps, tickTable } = instrumentRules(instrument, rules);
  if (bandBps === null) {
    return null;
  }
  return computePriceLimits({ ref: previousBar.close, bandBps, tickTable });
}
