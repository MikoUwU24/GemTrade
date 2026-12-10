import { CALENDAR_EVENT_KINDS, type CalendarEvent, type CalendarEventKind } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

const VI_NUMBER = new Intl.NumberFormat("vi-VN");
const ISO_SATURDAY = 6;

export interface CalendarRange {
  readonly from: string;
  readonly to: string;
}

/** `null` = every symbol (scope "all"); otherwise only these symbols (holidays are always included). */
type SymbolFilter = readonly string[] | null;

interface CorporateActionRow {
  readonly symbol: string;
  readonly kind: string;
  readonly ex_date: string;
  readonly record_date: string | null;
  readonly payment_date: string | null;
  readonly cash_per_share: number | null;
  readonly ratio_numerator: number | null;
  readonly ratio_denominator: number | null;
}

function inRange(date: string | null, range: CalendarRange): date is string {
  return date !== null && date >= range.from && date <= range.to;
}

function actionLabel(row: CorporateActionRow): string {
  if (row.kind === "cash_dividend" && row.cash_per_share !== null) {
    return `cổ tức ${VI_NUMBER.format(row.cash_per_share)} đ/cp`;
  }
  const ratio = `${String(row.ratio_numerator ?? "")}:${String(row.ratio_denominator ?? "")}`;
  return row.kind === "bonus_shares" ? `thưởng cổ phiếu ${ratio}` : `cổ tức cổ phiếu ${ratio}`;
}

function actionDetail(row: CorporateActionRow): CalendarEvent["detail"] {
  return {
    actionKind: row.kind,
    ...(row.cash_per_share === null ? {} : { cashPerShare: row.cash_per_share }),
    ...(row.ratio_numerator === null || row.ratio_denominator === null
      ? {}
      : { ratio: `${String(row.ratio_numerator)}:${String(row.ratio_denominator)}` }),
  };
}

/** One corporate action yields up to three dated events (BR-128). */
function corporateActionEvents(row: CorporateActionRow, range: CalendarRange): CalendarEvent[] {
  const label = actionLabel(row);
  const detail = actionDetail(row);
  const candidates: ReadonlyArray<{ kind: CalendarEventKind; date: string | null; title: string }> = [
    { kind: "ex_date", date: row.ex_date, title: `${row.symbol} giao dịch không hưởng quyền ${label}` },
    { kind: "record_date", date: row.record_date, title: `${row.symbol} chốt danh sách hưởng ${label}` },
    { kind: "payment_date", date: row.payment_date, title: `${row.symbol} thanh toán ${label}` },
  ];
  return candidates.flatMap(({ kind, date, title }) =>
    inRange(date, range) ? [{ date, kind, symbol: row.symbol, title, detail }] : [],
  );
}

async function listCorporateActionEvents(db: Kysely<DB>, range: CalendarRange, symbols: SymbolFilter): Promise<CalendarEvent[]> {
  let query = db
    .selectFrom("corporate_actions")
    .select(["symbol", "kind", "ex_date", "record_date", "payment_date", "cash_per_share", "ratio_numerator", "ratio_denominator"])
    .where("status", "<>", "conflict")
    .where((eb) =>
      eb.or([
        eb("ex_date", ">=", range.from).and("ex_date", "<=", range.to),
        eb("record_date", ">=", range.from).and("record_date", "<=", range.to),
        eb("payment_date", ">=", range.from).and("payment_date", "<=", range.to),
      ]),
    );
  if (symbols !== null) query = query.where("symbol", "in", symbols);
  const rows = await query.execute();
  return rows.flatMap((row) => corporateActionEvents(row, range));
}

async function listCoveredWarrantEvents(db: Kysely<DB>, range: CalendarRange, symbols: SymbolFilter): Promise<CalendarEvent[]> {
  let query = db
    .selectFrom("cw_details")
    .select(["symbol", "last_trading_date", "maturity_date"])
    .where((eb) =>
      eb.or([
        eb("last_trading_date", ">=", range.from).and("last_trading_date", "<=", range.to),
        eb("maturity_date", ">=", range.from).and("maturity_date", "<=", range.to),
      ]),
    );
  if (symbols !== null) query = query.where("symbol", "in", symbols);
  const rows = await query.execute();
  return rows.flatMap((row) => [
    ...(inRange(row.last_trading_date, range)
      ? [{ date: row.last_trading_date, kind: "cw_last_trading" as const, symbol: row.symbol, title: `${row.symbol} giao dịch cuối cùng`, detail: {} }]
      : []),
    ...(inRange(row.maturity_date, range)
      ? [{ date: row.maturity_date, kind: "cw_maturity" as const, symbol: row.symbol, title: `${row.symbol} đáo hạn`, detail: {} }]
      : []),
  ]);
}

async function listFuturesEvents(db: Kysely<DB>, range: CalendarRange, symbols: SymbolFilter): Promise<CalendarEvent[]> {
  let query = db
    .selectFrom("future_details")
    .select(["symbol", "last_trading_date"])
    .where("last_trading_date", ">=", range.from)
    .where("last_trading_date", "<=", range.to);
  if (symbols !== null) query = query.where("symbol", "in", symbols);
  const rows = await query.execute();
  return rows.map((row) => ({
    date: row.last_trading_date,
    kind: "futures_last_trading" as const,
    symbol: row.symbol,
    title: `${row.symbol} giao dịch cuối cùng (đáo hạn hợp đồng)`,
    detail: {},
  }));
}

/** `trading_calendar` stores only non-trading days; weekends are not holidays. */
async function listHolidayEvents(db: Kysely<DB>, range: CalendarRange): Promise<CalendarEvent[]> {
  const rows = await db
    .selectFrom("trading_calendar")
    .select("date")
    .where("is_trading_day", "=", false)
    .where("date", ">=", range.from)
    .where("date", "<=", range.to)
    .where(sql<number>`extract(isodow from date)`, "<", ISO_SATURDAY)
    .execute();
  return rows.map((row) => ({ date: row.date, kind: "holiday" as const, symbol: null, title: "Nghỉ lễ", detail: {} }));
}

export async function listWatchlistSymbols(db: Kysely<DB>, userId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("watchlist_items as wi")
    .innerJoin("watchlists as w", "w.id", "wi.watchlist_id")
    .select("wi.symbol")
    .distinct()
    .where("w.user_id", "=", userId)
    .execute();
  return rows.map((row) => row.symbol);
}

/** Symbols the user holds in any open (active) account: stock/ETF/CW positions or non-zero futures. */
export async function listHeldSymbols(db: Kysely<DB>, userId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("positions as p")
    .innerJoin("paper_accounts as a", "a.id", "p.account_id")
    .select("p.symbol")
    .where("a.user_id", "=", userId)
    .where("a.status", "=", "active")
    .where(sql<number>`p.qty_available + p.qty_held + p.qty_pending`, ">", 0)
    .union(
      db
        .selectFrom("futures_positions as f")
        .innerJoin("paper_accounts as a", "a.id", "f.account_id")
        .select("f.symbol")
        .where("a.user_id", "=", userId)
        .where("a.status", "=", "active")
        .where("f.net_qty", "<>", 0),
    )
    .execute();
  return rows.map((row) => row.symbol);
}

/** Same-day events follow the contract's kind order. */
const KIND_ORDER: ReadonlyMap<CalendarEventKind, number> = new Map(CALENDAR_EVENT_KINDS.map((kind, index) => [kind, index]));

function compareEvents(left: CalendarEvent, right: CalendarEvent): number {
  return (
    left.date.localeCompare(right.date) ||
    (KIND_ORDER.get(left.kind) ?? 0) - (KIND_ORDER.get(right.kind) ?? 0) ||
    (left.symbol ?? "").localeCompare(right.symbol ?? "")
  );
}

export async function listCalendarEvents(
  db: Kysely<DB>,
  input: { readonly range: CalendarRange; readonly symbols: SymbolFilter },
): Promise<CalendarEvent[]> {
  const { range, symbols } = input;
  const holidays = await listHolidayEvents(db, range);
  if (symbols !== null && symbols.length === 0) return holidays;
  const groups = await Promise.all([
    listCorporateActionEvents(db, range, symbols),
    listCoveredWarrantEvents(db, range, symbols),
    listFuturesEvents(db, range, symbols),
  ]);
  return [...holidays, ...groups.flat()].toSorted(compareEvents);
}
