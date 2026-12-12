import type { OrderNote, OrderNoteBody, OrderSide } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf, vndPerPriceUnit, type FillForTrip } from "@gemtrade/trading-core";
import type { Kysely, Selectable } from "kysely";

type NoteRow = Selectable<DB["order_journal_notes"]>;

/** Fills of one account in VND per unit: futures prices are converted with the contract multiplier. */
export async function loadJournalFills(db: Kysely<DB>, accountId: string): Promise<FillForTrip[]> {
  const rows = await db.selectFrom("fills as f")
    .innerJoin("orders as o", "o.id", "f.order_id")
    .innerJoin("instruments as i", "i.symbol", "o.symbol")
    .leftJoin("future_details as fd", "fd.symbol", "o.symbol")
    .select(["f.order_id", "o.symbol", "o.side", "f.qty", "f.price", "f.fee", "f.tax", "f.bar_ts", "i.price_scale", "fd.multiplier"])
    .where("o.account_id", "=", accountId)
    .orderBy("f.bar_ts").orderBy("f.id")
    .execute();
  return rows.map((row) => ({
    orderId: row.order_id, symbol: row.symbol, side: row.side as OrderSide, quantity: row.qty,
    price: row.multiplier === null ? row.price : row.price * vndPerPriceUnit({ multiplier: row.multiplier, priceScale: row.price_scale }),
    fee: row.fee, tax: row.tax, at: row.bar_ts.toISOString(), tradingDate: tradingDateOf(row.bar_ts),
  }));
}

export async function loadNonTradingDates(db: Kysely<DB>, range: { readonly from: string; readonly to: string }): Promise<Set<string>> {
  const rows = await db.selectFrom("trading_calendar").select("date")
    .where("market", "=", "vn")
    .where("is_trading_day", "=", false).where("date", ">=", range.from).where("date", "<=", range.to).execute();
  return new Set(rows.map((row) => row.date));
}

function toNote(row: NoteRow): OrderNote {
  return { orderId: row.order_id, reason: row.reason, exitPlan: row.exit_plan, tag: row.tag, updatedAt: row.updated_at.toISOString() };
}

export async function listOrderNotes(db: Kysely<DB>, accountId: string): Promise<OrderNote[]> {
  const rows = await db.selectFrom("order_journal_notes").selectAll().where("account_id", "=", accountId).orderBy("updated_at", "desc").execute();
  return rows.map(toNote);
}

/** Upserts the note of an order that belongs to the account; `undefined` when it does not. */
export async function saveOrderNote(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly orderId: string; readonly note: OrderNoteBody; readonly now: Date },
): Promise<OrderNote | undefined> {
  const order = await db.selectFrom("orders").select("id")
    .where("id", "=", input.orderId).where("account_id", "=", input.accountId).executeTakeFirst();
  if (order === undefined) return undefined;
  const fields = { reason: input.note.reason, exit_plan: input.note.exitPlan, tag: input.note.tag, updated_at: input.now };
  const row = await db.insertInto("order_journal_notes")
    .values({ order_id: order.id, account_id: input.accountId, ...fields })
    .onConflict((conflict) => conflict.column("order_id").doUpdateSet(fields))
    .returningAll().executeTakeFirstOrThrow();
  return toNote(row);
}

export async function loadNoteTags(db: Kysely<DB>, accountId: string): Promise<Map<string, string>> {
  const rows = await db.selectFrom("order_journal_notes").select(["order_id", "tag"])
    .where("account_id", "=", accountId).where("tag", "is not", null).execute();
  return new Map(rows.map((row) => [row.order_id, row.tag!]));
}
