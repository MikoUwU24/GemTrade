import type { Market } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { settlementDate } from "@gemtrade/trading-core";
import type { Kysely } from "kysely";

const LOOKAHEAD_MULTIPLIER = 2;
const CALENDAR_LOOKAHEAD_PADDING_DAYS = 14;
const MS_PER_DAY = 86_400_000;
const ISO_DATE_LENGTH = 10;

export async function loadSettlementDate(
  db: Kysely<DB>,
  input: { readonly tradeDate: string; readonly days: number; readonly market?: Market },
): Promise<string> {
  const lookaheadDays = input.days * LOOKAHEAD_MULTIPLIER + CALENDAR_LOOKAHEAD_PADDING_DAYS;
  const endDate = new Date(
    Date.parse(`${input.tradeDate}T00:00:00.000Z`) + lookaheadDays * MS_PER_DAY,
  )
    .toISOString()
    .slice(0, ISO_DATE_LENGTH);

  const rows = await db
    .selectFrom("trading_calendar")
    .select("date")
    .where("market", "=", input.market ?? "vn")
    .where("is_trading_day", "=", false)
    .where("date", ">=", input.tradeDate)
    .where("date", "<=", endDate)
    .execute();

  return settlementDate({
    tradeDate: input.tradeDate,
    days: input.days,
    nonTradingDates: new Set(rows.map((row) => row.date)),
  });
}

export interface MarketSessionWindow {
  readonly date: string;
  readonly opensAt: Date;
  readonly closesAt: Date;
  readonly breakStartsAt?: Date | null;
  readonly breakEndsAt?: Date | null;
}

/** Loads the regular session window (with any intraday break) for a market trading date, or null on non-trading days. */
export async function loadMarketSessionWindow(
  db: Kysely<DB>,
  input: { readonly market: Market; readonly tradingDate: string },
): Promise<MarketSessionWindow | null> {
  const row = await db
    .selectFrom("trading_calendar")
    .select(["date", "opens_at", "closes_at", "break_starts_at", "break_ends_at"])
    .where("market", "=", input.market)
    .where("date", "=", input.tradingDate)
    .where("is_trading_day", "=", true)
    .where("opens_at", "is not", null)
    .where("closes_at", "is not", null)
    .executeTakeFirst();
  if (row === undefined || row.opens_at === null || row.closes_at === null) {
    return null;
  }
  return {
    date: row.date,
    opensAt: row.opens_at,
    closesAt: row.closes_at,
    breakStartsAt: row.break_starts_at,
    breakEndsAt: row.break_ends_at,
  };
}
