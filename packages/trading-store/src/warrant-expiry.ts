import type { DB } from "@gemtrade/db";
import {
  basePolicy,
  parseConversionRatio,
  type RuleSet,
  sellTax,
  WARRANT_SETTLEMENT_SESSIONS,
  warrantExpiryPostings,
  warrantPayout,
  warrantSettlementPrice,
} from "@gemtrade/trading-core";
import type { Kysely, Transaction } from "kysely";

import { lockAccount } from "./accounts.js";
import { postJournal } from "./journal.js";
import { closeOrder } from "./lifecycle.js";
import { lockAccountOrder } from "./orders.js";
import { listPendingLots } from "./settlement.js";

const OPEN_ORDER_STATUSES = ["open", "partially_filled"] as const;

export interface WarrantExpiryRun {
  readonly warrantsSettled: number;
  readonly journalsPosted: number;
  readonly missingPrices: readonly string[];
}

interface MaturedWarrantRow {
  readonly symbol: string;
  readonly underlying: string;
  readonly exercisePrice: number;
  readonly conversionRatio: string;
  readonly maturityDate: string;
}

export async function loadUnderlyingCloses(
  db: Kysely<DB>,
  input: { readonly underlying: string; readonly beforeDate: string },
): Promise<{ readonly closes: readonly number[]; readonly source: "ohlcv_1d_raw" | "ohlcv_1d" } | null> {
  const rawRows = await db
    .selectFrom("ohlcv_1d_raw")
    .select(["date", "close"])
    .where("symbol", "=", input.underlying)
    .where("date", "<", input.beforeDate)
    .orderBy("date", "desc")
    .limit(WARRANT_SETTLEMENT_SESSIONS)
    .execute();

  if (rawRows.length === WARRANT_SETTLEMENT_SESSIONS) {
    return {
      closes: [...rawRows].reverse().map((row) => row.close),
      source: "ohlcv_1d_raw",
    };
  }

  const adjRows = await db
    .selectFrom("ohlcv_1d")
    .select(["date", "close"])
    .where("symbol", "=", input.underlying)
    .where("date", "<", input.beforeDate)
    .orderBy("date", "desc")
    .limit(WARRANT_SETTLEMENT_SESSIONS)
    .execute();

  if (adjRows.length === WARRANT_SETTLEMENT_SESSIONS) {
    return {
      closes: [...adjRows].reverse().map((row) => row.close),
      source: "ohlcv_1d",
    };
  }
  return null;
}

async function listMaturedUnsettledWarrants(
  db: Kysely<DB>,
  tradingDate: string,
): Promise<MaturedWarrantRow[]> {
  const rows = await db
    .selectFrom("cw_details")
    .innerJoin("instruments", "instruments.symbol", "cw_details.symbol")
    .leftJoin("instrument_settlements", "instrument_settlements.symbol", "cw_details.symbol")
    .select([
      "cw_details.symbol",
      "cw_details.underlying",
      "cw_details.exercise_price",
      "cw_details.conversion_ratio",
      "cw_details.maturity_date",
    ])
    .where("cw_details.maturity_date", "<=", tradingDate)
    .where("instrument_settlements.symbol", "is", null)
    .orderBy("cw_details.symbol", "asc")
    .execute();

  return rows.map((row) => ({
    symbol: row.symbol,
    underlying: row.underlying,
    exercisePrice: row.exercise_price,
    conversionRatio: String(row.conversion_ratio),
    maturityDate: row.maturity_date,
  }));
}

// The Python EOD flips the CW to expired the day after its last trading date, but this job
// must not depend on that run: an open sell would otherwise keep a hold on shares closed here.
async function expireOpenOrdersOn(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly symbol: string; readonly now: Date },
): Promise<void> {
  const openRows = await trx
    .selectFrom("orders")
    .select("id")
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .where("status", "in", [...OPEN_ORDER_STATUSES])
    .execute();
  for (const openRow of openRows) {
    const order = await lockAccountOrder(trx, { accountId: input.accountId, orderId: openRow.id });
    if (order !== undefined && OPEN_ORDER_STATUSES.includes(order.status as (typeof OPEN_ORDER_STATUSES)[number])) {
      await closeOrder(trx, { order, status: "expired", now: input.now });
    }
  }
}

async function settleWarrantForAccount(
  db: Kysely<DB>,
  warrant: MaturedWarrantRow,
  context: { readonly accountId: string; readonly settlementPrice: number; readonly tradingDate: string; readonly now: Date; readonly ruleSet: RuleSet },
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, context.accountId);
    await expireOpenOrdersOn(trx, { accountId: context.accountId, symbol: warrant.symbol, now: context.now });
    const pos = await trx
      .selectFrom("positions")
      .select(["qty_available", "qty_held"])
      .where("account_id", "=", context.accountId)
      .where("symbol", "=", warrant.symbol)
      .executeTakeFirst();
    const available = pos?.qty_available ?? 0;
    const held = pos?.qty_held ?? 0;
    const pendingLots = (await listPendingLots(trx, context.accountId)).filter((lot) => lot.symbol === warrant.symbol);
    const totalQty = available + held + pendingLots.reduce((sum, lot) => sum + lot.quantity, 0);
    if (totalQty <= 0) return false;

    const payout = warrantPayout({
      settlementPrice: context.settlementPrice,
      exercisePrice: warrant.exercisePrice,
      quantity: totalQty,
      conversionRatioScaled: parseConversionRatio(warrant.conversionRatio),
    });
    const tax = payout > 0 ? sellTax(payout, context.ruleSet.fees) : 0;
    const postings = warrantExpiryPostings({
      accountId: context.accountId,
      cashUnit: basePolicy.cashUnit,
      symbol: warrant.symbol,
      holdings: { available, held, pendingLots },
      payout,
      tax,
    });
    if (postings.length === 0) return false;

    return postJournal(trx, {
      accountId: context.accountId,
      kind: "instrument_expiry",
      refType: "instrument",
      refId: warrant.symbol,
      tradingDate: context.tradingDate,
      occurredAt: context.now,
      idempotencyKey: `cwx:${warrant.symbol}:${context.accountId}`,
      postings,
    });
  });
}

async function listWarrantHolderAccountIds(db: Kysely<DB>, symbol: string): Promise<string[]> {
  const rows = await db
    .selectFrom("positions")
    .innerJoin("paper_accounts", "paper_accounts.id", "positions.account_id")
    .select("positions.account_id")
    .where("positions.symbol", "=", symbol)
    .where("paper_accounts.kind", "=", "base")
    .where("paper_accounts.status", "<>", "closed")
    .where((eb) =>
      eb.or([
        eb("positions.qty_available", ">", 0),
        eb("positions.qty_held", ">", 0),
        eb("positions.qty_pending", ">", 0),
      ]),
    )
    .execute();
  return rows.map((row) => row.account_id);
}

async function settleSingleWarrant(
  db: Kysely<DB>,
  warrant: MaturedWarrantRow,
  input: { readonly tradingDate: string; readonly now: Date; readonly ruleSet: RuleSet },
): Promise<{ readonly settled: boolean; readonly journalsPosted: number }> {
  // Anchored on maturity, not the run date: a late or retried run must pay the same price.
  const closesData = await loadUnderlyingCloses(db, {
    underlying: warrant.underlying,
    beforeDate: warrant.maturityDate,
  });
  if (closesData === null) {
    return { settled: false, journalsPosted: 0 };
  }
  const settlementPrice = warrantSettlementPrice(closesData.closes);
  const holders = await listWarrantHolderAccountIds(db, warrant.symbol);
  let journalsPosted = 0;
  for (const accountId of holders) {
    const posted = await settleWarrantForAccount(db, warrant, {
      accountId,
      settlementPrice,
      tradingDate: input.tradingDate,
      now: input.now,
      ruleSet: input.ruleSet,
    });
    if (posted) journalsPosted += 1;
  }
  await db
    .insertInto("instrument_settlements")
    .values({
      symbol: warrant.symbol,
      settled_on: input.tradingDate,
      settlement_price: settlementPrice,
      closes_source: closesData.source,
    })
    .onConflict((oc) => oc.column("symbol").doNothing())
    .execute();
  await db.updateTable("instruments").set({ status: "expired" }).where("symbol", "=", warrant.symbol).execute();
  return { settled: true, journalsPosted };
}

export async function settleMaturedWarrants(
  db: Kysely<DB>,
  input: {
    readonly tradingDate: string;
    readonly now: Date;
    readonly rules: (tradingDate: string) => Promise<RuleSet>;
  },
): Promise<WarrantExpiryRun> {
  const warrants = await listMaturedUnsettledWarrants(db, input.tradingDate);
  if (warrants.length === 0) {
    return { warrantsSettled: 0, journalsPosted: 0, missingPrices: [] };
  }
  const ruleSet = await input.rules(input.tradingDate);
  const missingPrices: string[] = [];
  let warrantsSettled = 0;
  let journalsPosted = 0;

  for (const warrant of warrants) {
    const result = await settleSingleWarrant(db, warrant, {
      tradingDate: input.tradingDate,
      now: input.now,
      ruleSet,
    });
    if (!result.settled) {
      missingPrices.push(warrant.symbol);
    } else {
      warrantsSettled += 1;
      journalsPosted += result.journalsPosted;
    }
  }
  return { warrantsSettled, journalsPosted, missingPrices };
}
