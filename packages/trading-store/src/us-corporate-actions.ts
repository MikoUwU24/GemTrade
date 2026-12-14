import { MARKET_CURRENCY } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { averageCostAfterSplit, type RuleSet, splitOutcome, splitPostings } from "@gemtrade/trading-core";
import { type Kysely, type Transaction } from "kysely";

import { lockAccount } from "./accounts.js";
import {
  type ActionRow,
  applyCashActionToAccount,
  entitledHoldings,
  isActionApplicable,
} from "./corporate-actions.js";
import { requireCashPerShare, requireRatio } from "./corporate-action-terms.js";
import { closeOrder } from "./lifecycle.js";
import { postJournal } from "./journal.js";
import { lockOrder } from "./orders.js";

const US_CASH_UNIT = MARKET_CURRENCY.us;
const MS_PER_DAY = 86_400_000;
const ISO_DATE_LENGTH = 10;
const OPEN_ORDER_STATUSES = ["open", "partially_filled"] as const;

export interface CancelledOrder {
  readonly orderId: string;
  readonly userId: string;
}

export interface SplitShortfall {
  readonly actionId: number;
  readonly symbol: string;
  readonly accountId: string;
  /** Negative: reverse-split shares that could not be debited because they were no longer available. */
  readonly shortfall: number;
}

export interface FailedUsAction {
  readonly actionId: number;
  readonly symbol: string;
  readonly reason: string;
}

export interface UsCorporateActionRun {
  readonly actionsApplied: number;
  readonly actionsWaiting: number;
  readonly actionsFailed: readonly FailedUsAction[];
  readonly journalsPosted: number;
  readonly cancelledOrders: readonly CancelledOrder[];
  readonly shortfalls: readonly SplitShortfall[];
}

interface Holding {
  readonly accountId: string;
  readonly quantity: number;
}

function addCalendarDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, ISO_DATE_LENGTH);
}

function isDue(action: ActionRow, input: { readonly tradingDate: string; readonly ruleSet: RuleSet }): boolean {
  if (action.kind !== "cash_dividend") {
    return action.ex_date <= input.tradingDate;
  }
  const payDate =
    action.payment_date ??
    addCalendarDays(action.ex_date, input.ruleSet.corporateUs.cashPaymentFallbackDays);
  return payDate <= input.tradingDate;
}

async function cancelOpenOrders(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly now: Date },
): Promise<readonly CancelledOrder[]> {
  const open = await db
    .selectFrom("orders")
    .select(["id", "account_id"])
    .where("symbol", "=", input.symbol)
    .where("status", "in", [...OPEN_ORDER_STATUSES])
    .orderBy("placed_at", "asc")
    .execute();

  const cancelled: CancelledOrder[] = [];
  for (const head of open) {
    const userId = await db.transaction().execute(async (trx) => {
      const account = await lockAccount(trx, head.account_id);
      const order = await lockOrder(trx, head.id);
      if (order === undefined || (order.status !== "open" && order.status !== "partially_filled")) {
        return null;
      }
      await closeOrder(trx, { order, status: "cancelled", now: input.now });
      return account.userId;
    });
    if (userId !== null) cancelled.push({ orderId: head.id, userId });
  }
  return cancelled;
}

async function loadPreviousClose(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly exDate: string },
): Promise<number | null> {
  const row = await db
    .selectFrom("ohlcv_1d")
    .select("close")
    .where("symbol", "=", input.symbol)
    .where("date", "<", input.exDate)
    .orderBy("date", "desc")
    .limit(1)
    .executeTakeFirst();
  return row?.close ?? null;
}

async function readCurrentPosition(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly symbol: string },
) {
  return trx
    .selectFrom("positions")
    .select(["qty_available", "qty_held", "qty_pending", "avg_cost"])
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .executeTakeFirst();
}

async function rebaseAverageCost(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly averageCost: number;
    readonly quantityBefore: number;
    readonly entitled: number;
    readonly appliedDelta: number;
    readonly ratioNumerator: number;
    readonly ratioDenominator: number;
  },
): Promise<void> {
  const { accountId, symbol, ...cost } = input;
  await trx
    .updateTable("positions")
    .set({ avg_cost: averageCostAfterSplit(cost) })
    .where("account_id", "=", accountId)
    .where("symbol", "=", symbol)
    .execute();
}

/** The split is sized on the entitled quantity (end of the session before the ex-date), not on today's balance. */
async function applySplitToAccount(
  db: Kysely<DB>,
  input: {
    readonly action: ActionRow;
    readonly holding: Holding;
    readonly previousClose: number | null;
    readonly tradingDate: string;
    readonly now: Date;
  },
): Promise<{ readonly posted: boolean; readonly shortfall: number }> {
  const { action, holding } = input;
  const ratio = requireRatio(action);
  const ratioInput = { ratioNumerator: ratio.numerator, ratioDenominator: ratio.denominator };
  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, holding.accountId);
    const current = await readCurrentPosition(trx, { accountId: holding.accountId, symbol: action.symbol });
    const available = current?.qty_available ?? 0;
    const splitInput = { entitled: holding.quantity, available, previousClose: input.previousClose, ...ratioInput };
    const postings = splitPostings({ accountId: holding.accountId, symbol: action.symbol, cashUnit: US_CASH_UNIT, ...splitInput });
    if (postings.length === 0) return { posted: false, shortfall: 0 };
    const posted = await postJournal(trx, {
      accountId: holding.accountId,
      kind: "corporate_action",
      refType: "corporate_action",
      refId: String(action.id),
      tradingDate: input.tradingDate,
      occurredAt: input.now,
      idempotencyKey: `ca:${String(action.id)}:${holding.accountId}`,
      postings,
    });
    const { appliedDelta, shortfall } = splitOutcome(splitInput);
    if (posted && current !== undefined) {
      const quantityBefore = current.qty_available + current.qty_held + current.qty_pending;
      await rebaseAverageCost(trx, {
        accountId: holding.accountId,
        symbol: action.symbol,
        averageCost: current.avg_cost,
        quantityBefore,
        entitled: holding.quantity,
        appliedDelta,
        ...ratioInput,
      });
    }
    return { posted, shortfall: posted ? shortfall : 0 };
  });
}

interface DueOutcome {
  readonly journalsPosted: number;
  readonly cancelled: readonly CancelledOrder[];
  readonly shortfalls: readonly SplitShortfall[];
}

async function applyUsSplit(
  db: Kysely<DB>,
  action: ActionRow,
  input: { readonly tradingDate: string; readonly now: Date },
): Promise<DueOutcome> {
  const cancelled = await cancelOpenOrders(db, { symbol: action.symbol, now: input.now });
  const holdings = await entitledHoldings(db, {
    symbol: action.symbol,
    exDate: action.ex_date,
    accountKind: "international",
  });
  const previousClose = await loadPreviousClose(db, { symbol: action.symbol, exDate: action.ex_date });
  let journalsPosted = 0;
  const shortfalls: SplitShortfall[] = [];
  for (const holding of holdings) {
    const result = await applySplitToAccount(db, { action, holding, previousClose, ...input });
    if (result.posted) journalsPosted += 1;
    if (result.shortfall !== 0) {
      shortfalls.push({ actionId: action.id, symbol: action.symbol, accountId: holding.accountId, shortfall: result.shortfall });
    }
  }
  return { journalsPosted, cancelled, shortfalls };
}

async function applyUsDividend(
  db: Kysely<DB>,
  action: ActionRow,
  input: { readonly tradingDate: string; readonly now: Date },
): Promise<number> {
  requireCashPerShare(action);
  const holdings = await entitledHoldings(db, {
    symbol: action.symbol,
    exDate: action.ex_date,
    accountKind: "international",
  });
  let journalsPosted = 0;
  for (const holding of holdings) {
    if (await applyCashActionToAccount(db, { action, holding, cashUnit: US_CASH_UNIT, ...input })) {
      journalsPosted += 1;
    }
  }
  return journalsPosted;
}

async function applyDueAction(
  db: Kysely<DB>,
  action: ActionRow,
  input: { readonly tradingDate: string; readonly now: Date },
): Promise<DueOutcome> {
  if (action.kind !== "split" && action.kind !== "cash_dividend") {
    throw new Error(`US corporate action kind ${action.kind} is not supported`);
  }
  const outcome =
    action.kind === "split"
      ? await applyUsSplit(db, action, input)
      : { journalsPosted: await applyUsDividend(db, action, input), cancelled: [], shortfalls: [] };
  await db.updateTable("corporate_actions").set({ applied_at: input.now }).where("id", "=", action.id).execute();
  return outcome;
}

/**
 * Applies due US `corporate_actions` (splits and cash dividends) to international accounts in the
 * USD wallet. A split first cancels every open order of the symbol so holds are released.
 * An action that fails stays unapplied and is reported; the others still run.
 */
export async function applyUsCorporateActions(
  db: Kysely<DB>,
  input: {
    readonly tradingDate: string;
    readonly now: Date;
    readonly rules: (tradingDate: string) => Promise<RuleSet>;
  },
): Promise<UsCorporateActionRun> {
  const unapplied = await db
    .selectFrom("corporate_actions")
    .innerJoin("instruments", "instruments.symbol", "corporate_actions.symbol")
    .selectAll("corporate_actions")
    .where("instruments.market", "=", "us")
    .where("applied_at", "is", null)
    .orderBy("ex_date", "asc")
    .orderBy("id", "asc")
    .execute();

  let actionsApplied = 0;
  let actionsWaiting = 0;
  let journalsPosted = 0;
  const actionsFailed: FailedUsAction[] = [];
  const cancelledOrders: CancelledOrder[] = [];
  const shortfalls: SplitShortfall[] = [];

  for (const action of unapplied) {
    try {
      // Loading the rule set is inside the try so one ex-date without CORPORATE_US fails only its action.
      const ruleSet = await input.rules(action.ex_date);
      if (
        !isActionApplicable(action, ruleSet.corporateUs.primarySource) ||
        !isDue(action, { tradingDate: input.tradingDate, ruleSet })
      ) {
        actionsWaiting += 1;
        continue;
      }
      const outcome = await applyDueAction(db, action, input);
      journalsPosted += outcome.journalsPosted;
      cancelledOrders.push(...outcome.cancelled);
      shortfalls.push(...outcome.shortfalls);
      actionsApplied += 1;
    } catch (error) {
      actionsFailed.push({
        actionId: action.id,
        symbol: action.symbol,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { actionsApplied, actionsWaiting, actionsFailed, journalsPosted, cancelledOrders, shortfalls };
}
