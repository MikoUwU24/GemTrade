import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

import { ProblemError } from "../problem.js";

const HTTP_UNPROCESSABLE = 422;

export interface InstrumentMarketInfo {
  readonly symbol: string;
  readonly market: string;
}

export async function findInstrumentMarket(
  db: Kysely<DB>,
  symbol: string,
): Promise<InstrumentMarketInfo | undefined> {
  return db
    .selectFrom("instruments")
    .select(["symbol", "market"])
    .where("symbol", "=", symbol)
    .executeTakeFirst();
}

/** Rejects non-VN instruments with 422 INSTRUMENT_MARKET_UNSUPPORTED on VN-only features. */
export function assertVnInstrument(instrument: InstrumentMarketInfo): void {
  if (instrument.market !== "vn") {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "INSTRUMENT_MARKET_UNSUPPORTED",
      `Instrument ${instrument.symbol} is in market "${instrument.market}"; this feature supports VN instruments only.`,
    );
  }
}
