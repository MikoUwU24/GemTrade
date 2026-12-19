import type { Market, OrderType } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Insertable, Kysely, Selectable, Transaction } from "kysely";

export type OrderRow = Selectable<DB["orders"]>;
export type FillRow = Selectable<DB["fills"]>;
export type NewOrder = Insertable<DB["orders"]>;
export type NewFill = Insertable<DB["fills"]>;

const OPEN_STATUSES = ["open", "partially_filled"] as const;

export async function findOrderByClientId(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly clientOrderId: string },
): Promise<OrderRow | undefined> {
  return trx
    .selectFrom("orders")
    .selectAll()
    .where("account_id", "=", input.accountId)
    .where("client_order_id", "=", input.clientOrderId)
    .executeTakeFirst();
}

export async function insertOrder(trx: Transaction<DB>, order: NewOrder): Promise<OrderRow> {
  return trx.insertInto("orders").values(order).returningAll().executeTakeFirstOrThrow();
}

export async function lockOrder(trx: Transaction<DB>, orderId: string): Promise<OrderRow | undefined> {
  return trx.selectFrom("orders").selectAll().where("id", "=", orderId).forUpdate().executeTakeFirst();
}

/** Locks the order only if it belongs to the account already locked by the caller (Ruling 22 lock order). */
export async function lockAccountOrder(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly orderId: string },
): Promise<OrderRow | undefined> {
  return trx
    .selectFrom("orders")
    .selectAll()
    .where("id", "=", input.orderId)
    .where("account_id", "=", input.accountId)
    .forUpdate()
    .executeTakeFirst();
}

export async function listOpenOrderIds(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly tradingDate: string },
): Promise<string[]> {
  const rows = await db
    .selectFrom("orders")
    .select("id")
    .where("symbol", "=", input.symbol)
    .where("trading_date", "=", input.tradingDate)
    .where("status", "in", [...OPEN_STATUSES])
    .orderBy("placed_at", "asc")
    .execute();
  return rows.map((row) => row.id);
}

export async function listOpenOrderIdsByMarket(
  db: Kysely<DB>,
  input: { readonly market: string; readonly throughTradingDate: string; readonly type?: OrderType },
): Promise<string[]> {
  let query = db.selectFrom("orders").select("id");
  if (input.type !== undefined) query = query.where("type", "=", input.type);
  const rows = await query
    .where("market", "=", input.market)
    .where("trading_date", "<=", input.throughTradingDate)
    .where("status", "in", [...OPEN_STATUSES])
    .orderBy("placed_at", "asc")
    .execute();
  return rows.map((row) => row.id);
}

export async function listOpenOrderIdsBefore(
  db: Kysely<DB>,
  tradingDate: string,
  market?: Market,
): Promise<string[]> {
  if (market !== undefined) {
    const rows = await db
      .selectFrom("orders")
      .innerJoin("instruments", "instruments.symbol", "orders.symbol")
      .select("orders.id")
      .where("instruments.market", "=", market)
      .where("orders.trading_date", "<", tradingDate)
      .where("orders.status", "in", [...OPEN_STATUSES])
      .orderBy("orders.placed_at", "asc")
      .execute();
    return rows.map((row) => row.id);
  }
  const rows = await db
    .selectFrom("orders")
    .select("id")
    .where("trading_date", "<", tradingDate)
    .where("status", "in", [...OPEN_STATUSES])
    .orderBy("placed_at", "asc")
    .execute();
  return rows.map((row) => row.id);
}

export interface OpenUsOrder {
  readonly id: string;
  readonly symbol: string;
}

export async function listOpenUsOrders(
  db: Kysely<DB>,
  throughTradingDate: string,
): Promise<OpenUsOrder[]> {
  return listOpenMarketOrders(db, { market: "us", throughTradingDate });
}

/** Open orders of one international market's instruments through `throughTradingDate` (oldest first). */
export async function listOpenMarketOrders(
  db: Kysely<DB>,
  input: { readonly market: Market; readonly throughTradingDate: string },
): Promise<OpenUsOrder[]> {
  const { throughTradingDate } = input;
  return db
    .selectFrom("orders")
    .innerJoin("instruments", "instruments.symbol", "orders.symbol")
    .select(["orders.id", "orders.symbol"])
    .where("instruments.market", "=", input.market)
    .where("orders.trading_date", "<=", throughTradingDate)
    .where("orders.status", "in", [...OPEN_STATUSES])
    .orderBy("orders.placed_at", "asc")
    .execute();
}

/** I4: records the end of the last US bar the locked order was matched against (either stream). */
export async function advanceOrderMatchedThrough(
  trx: Transaction<DB>,
  input: { readonly orderId: string; readonly matchedThrough: Date },
): Promise<void> {
  await trx
    .updateTable("orders")
    .set({ matched_through: input.matchedThrough })
    .where("id", "=", input.orderId)
    .execute();
}

export async function listOpenOrderIdsOnInactiveInstruments(db: Kysely<DB>): Promise<string[]> {
  const rows = await db
    .selectFrom("orders")
    .innerJoin("instruments", "instruments.symbol", "orders.symbol")
    .select("orders.id")
    .where("orders.status", "in", [...OPEN_STATUSES])
    .where("instruments.status", "<>", "listed")
    .orderBy("orders.placed_at", "asc")
    .execute();
  return rows.map((row) => row.id);
}

export async function listUnfilledMarketOrderIds(
  db: Kysely<DB>,
  tradingDate: string,
): Promise<string[]> {
  const rows = await db
    .selectFrom("orders")
    .select("id")
    .where("trading_date", "=", tradingDate)
    .where("type", "=", "MKT")
    .where("filled_qty", "=", 0)
    .where("status", "=", "open")
    .orderBy("placed_at", "asc")
    .execute();
  return rows.map((row) => row.id);
}

export async function insertFill(trx: Transaction<DB>, fill: NewFill): Promise<boolean> {
  const row = await trx
    .insertInto("fills")
    .values(fill)
    .onConflict((oc) => oc.columns(["order_id", "bar_ts"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  return row !== undefined;
}

export async function recordFillOnOrder(
  trx: Transaction<DB>,
  input: {
    readonly order: OrderRow;
    readonly quantity: number;
    readonly cashReleased: number;
    readonly now: Date;
  },
): Promise<OrderRow> {
  const nextFilledQty = input.order.filled_qty + input.quantity;
  const nextStatus = nextFilledQty === input.order.qty ? "filled" : "partially_filled";
  const nextHeldCash = input.order.held_cash_remaining - input.cashReleased;

  return trx
    .updateTable("orders")
    .set({
      filled_qty: nextFilledQty,
      status: nextStatus,
      held_cash_remaining: nextHeldCash,
      updated_at: input.now,
    })
    .where("id", "=", input.order.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function listOrders(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly tradingDate: string },
): Promise<OrderRow[]> {
  return db
    .selectFrom("orders")
    .selectAll()
    .where("account_id", "=", input.accountId)
    .where("trading_date", "=", input.tradingDate)
    .orderBy("placed_at", "desc")
    .execute();
}

/** One exchange group's session: its orders are listed for that exchange's own trading date. */
export interface ExchangeSession {
  readonly exchanges: readonly string[];
  readonly tradingDate: string;
}

/**
 * Orders of today's session on each exchange. An international account trades New York, Europe and
 * Tokyo, whose dates differ at the same instant (01:00 UTC is still yesterday in New York).
 */
export async function listOrdersBySession(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly sessions: readonly ExchangeSession[] },
): Promise<OrderRow[]> {
  return db
    .selectFrom("orders")
    .selectAll()
    .where("account_id", "=", input.accountId)
    .where((eb) =>
      eb.or(
        input.sessions.map((session) =>
          eb.and([eb("market", "in", [...session.exchanges]), eb("trading_date", "=", session.tradingDate)]),
        ),
      ),
    )
    .orderBy("placed_at", "desc")
    .execute();
}

export async function findOrderWithFills(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly orderId: string },
): Promise<{ readonly order: OrderRow; readonly fills: readonly FillRow[] } | undefined> {
  const order = await db
    .selectFrom("orders")
    .selectAll()
    .where("id", "=", input.orderId)
    .where("account_id", "=", input.accountId)
    .executeTakeFirst();

  if (order === undefined) {
    return undefined;
  }

  const fills = await db
    .selectFrom("fills")
    .selectAll()
    .where("order_id", "=", order.id)
    .orderBy("bar_ts", "asc")
    .execute();

  return { order, fills };
}
