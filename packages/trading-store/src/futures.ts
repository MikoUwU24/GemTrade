import { isContinuousFuturesAlias, type OrderSide, orderSideSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  type FuturesAccountState,
  type FuturesContract,
  type FuturesExposure,
  type FuturesOpenOrder,
  type FuturesPositionState,
  type LiquidationStep,
  vndPerPriceUnit,
} from "@gemtrade/trading-core";
import { type Kysely, sql, type Transaction } from "kysely";

import { closeOrder } from "./lifecycle.js";
import { lockAccountOrder } from "./orders.js";

const OPEN_ORDER_STATUSES = ["open", "partially_filled"] as const;
const CANCELLABLE_LIQUIDATION_ORIGINS = ["user", "conditional"] as const;
const INSTRUMENTS_SYMBOL_COL = "instruments.symbol" as const;

export async function loadFuturesContract(
  db: Kysely<DB>,
  symbol: string,
): Promise<FuturesContract | undefined> {
  const row = await db
    .selectFrom("instruments")
    .innerJoin("future_details", "future_details.symbol", INSTRUMENTS_SYMBOL_COL)
    .select([
      INSTRUMENTS_SYMBOL_COL,
      "instruments.price_scale",
      "future_details.multiplier",
      "future_details.last_trading_date",
    ])
    .where(INSTRUMENTS_SYMBOL_COL, "=", symbol)
    .executeTakeFirst();

  if (row === undefined) {
    return undefined;
  }
  return {
    symbol: row.symbol,
    vndPerPriceUnit: vndPerPriceUnit({ multiplier: row.multiplier, priceScale: row.price_scale }),
    lastTradingDate: row.last_trading_date,
  };
}

function queryOpenFuturesPositions(db: Kysely<DB>, accountId: string) {
  return db
    .selectFrom("futures_positions")
    .innerJoin("instruments", INSTRUMENTS_SYMBOL_COL, "futures_positions.symbol")
    .innerJoin("future_details", "future_details.symbol", "futures_positions.symbol")
    .select([
      "futures_positions.symbol",
      "futures_positions.net_qty",
      "futures_positions.avg_price",
      "futures_positions.last_settle_price",
      "instruments.price_scale",
      "future_details.multiplier",
    ])
    .where("futures_positions.account_id", "=", accountId)
    .where("futures_positions.net_qty", "<>", 0)
    .execute();
}

function queryOpenFuturesOrders(db: Kysely<DB>, accountId: string) {
  return db
    .selectFrom("orders")
    .innerJoin("instruments", INSTRUMENTS_SYMBOL_COL, "orders.symbol")
    .innerJoin("future_details", "future_details.symbol", "orders.symbol")
    .select([
      "orders.symbol",
      "orders.side",
      "orders.qty",
      "orders.filled_qty",
      "orders.margin_price",
      "instruments.price_scale",
      "future_details.multiplier",
    ])
    .where("orders.account_id", "=", accountId)
    .where("orders.market", "=", "DERIVATIVES")
    .where("orders.status", "in", [...OPEN_ORDER_STATUSES])
    .execute();
}

export async function readFuturesAccountState(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly marks: ReadonlyMap<string, number> },
): Promise<FuturesAccountState> {
  const [balanceRow, positionRows, orderRows] = await Promise.all([
    db
      .selectFrom("futures_balances")
      .select("cash")
      .where("account_id", "=", input.accountId)
      .executeTakeFirst(),
    queryOpenFuturesPositions(db, input.accountId),
    queryOpenFuturesOrders(db, input.accountId),
  ]);

  const positions: FuturesExposure[] = positionRows.map((row) => ({
    symbol: row.symbol,
    netQuantity: row.net_qty,
    avgPrice: row.avg_price,
    lastSettlePrice: row.last_settle_price,
    markPrice: input.marks.get(row.symbol) ?? null,
    vndPerPriceUnit: vndPerPriceUnit({ multiplier: row.multiplier, priceScale: row.price_scale }),
  }));

  const openOrders: FuturesOpenOrder[] = orderRows.map((row) => {
    if (row.margin_price === null) {
      throw new Error(`Open derivatives order on ${row.symbol} is missing margin_price`);
    }
    return {
      symbol: row.symbol,
      side: orderSideSchema.parse(row.side),
      remainingQuantity: row.qty - row.filled_qty,
      marginPrice: row.margin_price,
      vndPerPriceUnit: vndPerPriceUnit({ multiplier: row.multiplier, priceScale: row.price_scale }),
    };
  });

  return {
    cash: balanceRow?.cash ?? 0,
    positions,
    openOrders,
  };
}

export async function lockFuturesPosition(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly symbol: string },
): Promise<FuturesPositionState> {
  const row = await trx
    .selectFrom("futures_positions")
    .select(["net_qty", "avg_price", "last_settle_price"])
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .forUpdate()
    .executeTakeFirst();

  if (row === undefined) {
    return { netQuantity: 0, avgPrice: 0, lastSettlePrice: null };
  }
  return {
    netQuantity: row.net_qty,
    avgPrice: row.avg_price,
    lastSettlePrice: row.last_settle_price,
  };
}

/**
 * Unfilled quantity of the account's open derivatives orders on one symbol and side. Read after
 * `lockFuturesPosition` so a reduce-only close sees every close placed before it (FR2).
 */
export async function sumOpenFuturesOrderQuantity(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly symbol: string; readonly side: OrderSide },
): Promise<number> {
  const rows = await trx
    .selectFrom("orders")
    .select(["qty", "filled_qty"])
    .where("account_id", "=", input.accountId)
    .where("market", "=", "DERIVATIVES")
    .where("symbol", "=", input.symbol)
    .where("side", "=", input.side)
    .where("status", "in", [...OPEN_ORDER_STATUSES])
    .execute();
  return rows.reduce((total, row) => total + row.qty - row.filled_qty, 0);
}

export async function saveFuturesPositionPrices(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly position: FuturesPositionState;
  },
): Promise<void> {
  const row = await trx
    .updateTable("futures_positions")
    .set({
      avg_price: input.position.avgPrice,
      last_settle_price: input.position.lastSettlePrice,
      updated_at: sql`now()`,
    })
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .returning("net_qty")
    .executeTakeFirstOrThrow();

  if (row.net_qty !== input.position.netQuantity) {
    throw new Error(
      `futures_positions.net_qty (${String(row.net_qty)}) does not match expected ${String(input.position.netQuantity)}`,
    );
  }
}

export async function resolveFuturesAlias(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly tradingDate: string },
): Promise<{ readonly contract: string; readonly alias: string | null } | null> {
  if (!isContinuousFuturesAlias(input.symbol)) {
    return { contract: input.symbol, alias: null };
  }
  const result = await sql<{ symbol: string }>`
    SELECT symbol FROM continuous_futures_on(${input.tradingDate}::date) WHERE alias = ${input.symbol}
  `.execute(db);
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return { contract: row.symbol, alias: input.symbol };
}

export async function listAccountsWithPosition(
  db: Kysely<DB>,
  symbol: string,
): Promise<{ readonly accountId: string; readonly userId: string }[]> {
  const rows = await db
    .selectFrom("futures_positions")
    .innerJoin("paper_accounts", "paper_accounts.id", "futures_positions.account_id")
    .select(["futures_positions.account_id", "paper_accounts.user_id"])
    .where("futures_positions.symbol", "=", symbol)
    .where("futures_positions.net_qty", "<>", 0)
    .where("paper_accounts.status", "=", "active")
    .where("paper_accounts.user_id", "is not", null)
    .orderBy("futures_positions.account_id", "asc")
    .execute();

  return rows.map((row) => ({
    accountId: row.account_id,
    userId: row.user_id!,
  }));
}

export async function listOpenLiquidationSteps(
  db: Kysely<DB>,
  accountId: string,
): Promise<LiquidationStep[]> {
  const rows = await db
    .selectFrom("orders")
    .select(["symbol", "side", "qty", "filled_qty"])
    .where("account_id", "=", accountId)
    .where("origin", "=", "liquidation")
    .where("status", "in", [...OPEN_ORDER_STATUSES])
    .execute();

  return rows
    .filter((row) => row.qty > row.filled_qty)
    .map((row) => ({
      symbol: row.symbol,
      side: orderSideSchema.parse(row.side),
      quantity: row.qty - row.filled_qty,
    }));
}

export async function freezeAccount(trx: Transaction<DB>, accountId: string): Promise<void> {
  await trx
    .updateTable("paper_accounts")
    .set({ status: "frozen" })
    .where("id", "=", accountId)
    .where("status", "=", "active")
    .execute();
}

/**
 * Cancels every open non-liquidation derivatives order (`user` and `conditional`) on the account
 * before `planLiquidation` runs (BR-54, FR2). Leaving triggered or resting `conditional` orders
 * open could double-close/flip the position or remain open on an insolvent frozen account.
 */
export async function cancelOpenUserFuturesOrders(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly now: Date },
): Promise<string[]> {
  const openOrders = await trx
    .selectFrom("orders")
    .select("id")
    .where("account_id", "=", input.accountId)
    .where("market", "=", "DERIVATIVES")
    .where("origin", "in", [...CANCELLABLE_LIQUIDATION_ORIGINS])
    .where("status", "in", [...OPEN_ORDER_STATUSES])
    .execute();

  const cancelledOrderIds: string[] = [];
  for (const openRow of openOrders) {
    const lockedOrder = await lockAccountOrder(trx, {
      accountId: input.accountId,
      orderId: openRow.id,
    });
    if (
      lockedOrder !== undefined &&
      (lockedOrder.status === "open" || lockedOrder.status === "partially_filled")
    ) {
      await closeOrder(trx, { order: lockedOrder, status: "cancelled", now: input.now });
      cancelledOrderIds.push(lockedOrder.id);
    }
  }
  return cancelledOrderIds;
}
