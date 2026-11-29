import type { OrderSide, OrderStatus, OrderType } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  assertSafeInt,
  type BarInput,
  basePolicy,
  type FillDraft,
  type FillOutcome,
  instrumentRules,
  isAtoLapsedAt,
  matchOrderOnBar,
  nextAverageCost,
  type PriceLimits,
  type RuleSet,
} from "@gemtrade/trading-core";
import {
  insertFill,
  loadPriceLimits,
  loadSettlementDate,
  loadTradableInstrument,
  lockAccount,
  lockOrder,
  type OrderRow,
  postJournal,
  recordFillOnOrder,
} from "@gemtrade/trading-store";
import type { Redis } from "ioredis";
import type { Kysely, Transaction } from "kysely";

import { publishOrderChanged, type WorkerLogger } from "../publish.js";
import { commitFuturesFillTransaction, loadFuturesContractOrWarn } from "./apply-futures-fill.js";
import { expireOrder } from "./expiry.js";

export type FillResult = "filled" | "no_match" | "duplicate" | "closed" | "expired";

export interface MatcherDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly rules: (tradingDate: string) => Promise<RuleSet>;
  readonly now: () => Date;
  readonly log: WorkerLogger;
  readonly channels: { readonly tradeOrders: string };
}

export async function updateBuyAverageCost(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly quantity: number;
    readonly cost: number;
    readonly fee: number;
  },
): Promise<void> {
  const pos = await trx
    .selectFrom("positions")
    .select(["qty_available", "qty_held", "qty_pending", "avg_cost"])
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .executeTakeFirstOrThrow();

  const previousTotal = pos.qty_available + pos.qty_held + pos.qty_pending - input.quantity;
  const nextAvg = nextAverageCost({
    previousQuantity: Math.max(0, previousTotal),
    previousAverage: pos.avg_cost,
    quantity: input.quantity,
    cost: input.cost,
    fee: input.fee,
  });

  await trx
    .updateTable("positions")
    .set({ avg_cost: nextAvg })
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .execute();
}

async function persistFill(
  trx: Transaction<DB>,
  input: {
    readonly order: OrderRow;
    readonly draft: FillDraft;
    readonly outcome: FillOutcome;
    readonly now: Date;
  },
): Promise<OrderRow | null> {
  const { order, draft, outcome, now } = input;
  const barTs = new Date(draft.barStartMs);
  const inserted = await insertFill(trx, {
    order_id: order.id,
    bar_ts: barTs,
    qty: draft.quantity,
    price: draft.price,
    fee: outcome.fee,
    tax: outcome.tax,
  });
  if (!inserted) return null;

  await postJournal(trx, {
    accountId: order.account_id,
    kind: "order_fill",
    refType: "order",
    refId: order.id,
    tradingDate: order.trading_date,
    occurredAt: now,
    idempotencyKey: `fill:${order.id}:${String(draft.barStartMs)}`,
    postings: outcome.postings,
  });
  if (order.side === "buy") {
    const cost = assertSafeInt(draft.quantity * draft.price, "fillBuyCost");
    await updateBuyAverageCost(trx, {
      accountId: order.account_id,
      symbol: order.symbol,
      quantity: draft.quantity,
      cost,
      fee: outcome.fee,
    });
  }
  return recordFillOnOrder(trx, {
    order,
    quantity: draft.quantity,
    cashReleased: outcome.cashReleased,
    now,
  });
}

export async function commitFillTransaction(
  deps: MatcherDeps,
  input: {
    readonly accountId: string;
    readonly orderId: string;
    readonly rules: RuleSet;
    readonly limits: PriceLimits;
    readonly lotSize: number;
    readonly settlementDays: number;
    readonly computeDraft: (order: OrderRow) => FillDraft | null;
  },
): Promise<{ readonly result: FillResult; readonly userId: string | null; readonly status: OrderStatus | null }> {
  const now = deps.now();
  return deps.db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, input.accountId);
    const order = await lockOrder(trx, input.orderId);
    if (order === undefined || (order.status !== "open" && order.status !== "partially_filled")) {
      return { result: "closed", userId: null, status: null };
    }
    const draft = input.computeDraft(order);
    if (draft === null) return { result: "no_match", userId: null, status: null };

    const availableOn =
      order.side === "buy"
        ? await loadSettlementDate(trx, { tradeDate: order.trading_date, days: input.settlementDays })
        : order.trading_date;
    const outcome = basePolicy.fillPostings({
      accountId: order.account_id,
      symbol: order.symbol,
      side: order.side as OrderSide,
      fill: { quantity: draft.quantity, price: draft.price },
      order: {
        quantity: order.qty,
        filledQuantity: order.filled_qty,
        holdPrice: order.hold_price,
        heldCashRemaining: order.held_cash_remaining,
      },
      fees: input.rules.fees,
      lotSize: input.lotSize,
      availableOn,
    });
    const updated = await persistFill(trx, { order, draft, outcome, now });
    if (updated === null) return { result: "duplicate", userId: null, status: null };
    return { result: "filled", userId: account.userId, status: updated.status as OrderStatus };
  });
}

async function dispatchBarFill(
  deps: MatcherDeps,
  input: {
    readonly accountId: string;
    readonly orderId: string;
    readonly instrument: Awaited<ReturnType<typeof loadTradableInstrument>> & {};
    readonly rules: RuleSet;
    readonly limits: PriceLimits;
    readonly bar: BarInput;
  },
): Promise<{ readonly result: FillResult; readonly userId: string | null; readonly status: OrderStatus | null }> {
  const { accountId, orderId, instrument, rules, limits, bar } = input;
  const makeDraft = (lotSize: number) => (order: OrderRow) =>
    matchOrderOnBar({
      order: {
        side: order.side as OrderSide,
        type: order.type as OrderType,
        quantity: order.qty,
        filledQuantity: order.filled_qty,
        limitPrice: order.limit_price,
        eligibleFromMs: order.eligible_from.getTime(),
        tradingDate: order.trading_date,
      },
      bar,
      context: { lotSize, matching: rules.matching, limits },
    });

  if (instrument.kind === "future") {
    const contract = await loadFuturesContractOrWarn(deps, { orderId, symbol: instrument.symbol });
    if (contract === undefined) return { result: "closed", userId: null, status: null };
    return commitFuturesFillTransaction(deps, {
      accountId,
      orderId,
      rules,
      contract,
      computeDraft: makeDraft(rules.futures.lotSize),
    });
  }
  const { lotSize, settlementDays } = instrumentRules(instrument, rules);
  return commitFillTransaction(deps, {
    accountId,
    orderId,
    rules,
    limits,
    lotSize,
    settlementDays,
    computeDraft: makeDraft(lotSize),
  });
}

export async function applyBarFill(
  deps: MatcherDeps,
  input: { readonly orderId: string; readonly bar: BarInput },
): Promise<FillResult> {
  const orderHead = await deps.db
    .selectFrom("orders")
    .select(["account_id", "symbol", "trading_date", "status", "type"])
    .where("id", "=", input.orderId)
    .executeTakeFirst();
  if (orderHead === undefined || (orderHead.status !== "open" && orderHead.status !== "partially_filled")) {
    return "closed";
  }
  if (orderHead.type === "ATO" && isAtoLapsedAt({ tradingDate: orderHead.trading_date, atMs: input.bar.startMs })) {
    return (await expireOrder(deps, input.orderId)) ? "expired" : "closed";
  }
  const instrument = await loadTradableInstrument(deps.db, orderHead.symbol);
  if (instrument === undefined) return "closed";
  const rules = await deps.rules(orderHead.trading_date);
  const limits = await loadPriceLimits(deps.db, { instrument, tradingDate: orderHead.trading_date, rules });
  if (limits === null) return "no_match";

  const txOutcome = await dispatchBarFill(deps, {
    accountId: orderHead.account_id,
    orderId: input.orderId,
    instrument,
    rules,
    limits,
    bar: input.bar,
  });
  if (txOutcome.result === "filled" && txOutcome.status !== null) {
    await publishOrderChanged({
      redis: deps.redis, userId: txOutcome.userId, orderId: input.orderId, status: txOutcome.status, log: deps.log,
    });
  }
  return txOutcome.result;
}
