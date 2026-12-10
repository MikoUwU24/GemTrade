import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

import { loadSettlementDate } from "./calendar.js";

/**
 * The N-th trading date strictly after `from`. `trading_calendar` stores only non-trading
 * weekdays, so this shares the weekday + holiday walk with T+2 settlement (one source of truth).
 */
export async function addTradingSessions(
  db: Kysely<DB>,
  input: { readonly from: string; readonly sessions: number },
): Promise<string> {
  if (!Number.isInteger(input.sessions) || input.sessions < 1) {
    throw new RangeError(`sessions must be a positive integer, got ${String(input.sessions)}.`);
  }
  return loadSettlementDate(db, { tradeDate: input.from, days: input.sessions });
}
