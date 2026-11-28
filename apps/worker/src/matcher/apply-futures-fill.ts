import type { OrderSide, OrderStatus } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { derivativesPolicy, type FillDraft, type FuturesContract, type RuleSet } from "@gemtrade/trading-core";
import {
  insertFill,
  lockAccount,
  lockFuturesPosition,
  lockOrder,
  type OrderRow,
  postJournal,
  recordFillOnOrder,
  saveFuturesPositionPrices,
} from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

import type { FillResult, MatcherDeps } from "./apply-bar-fill.js";

async function persistFuturesFill(
  trx: Transaction<DB>,
  input: {
    readonly order: OrderRow;
    readonly draft: FillDraft;
    readonly contract: FuturesContract;
    readonly rules: RuleSet;
    readonly now: Date;
  },
): Promise<OrderRow | null> {
  const { order, draft, contract, rules, now } = input;
  const position = await lockFuturesPosition(trx, { accountId: order.account_id, symbol: order.symbol });
  const outcome = derivativesPolicy.fillPostings({
    accountId: order.account_id,
    symbol: order.symbol,
    side: order.side as OrderSide,
    fill: { quantity: draft.quantity, price: draft.price },
    position,
    contract,
    rules: rules.futures,
  });
  const inserted = await insertFill(trx, {
    order_id: order.id, bar_ts: new Date(draft.barStartMs),
    qty: draft.quantity, price: draft.price, fee: outcome.fee, tax: outcome.tax,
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
  await saveFuturesPositionPrices(trx, { accountId: order.account_id, symbol: order.symbol, position: outcome.next });
  return recordFillOnOrder(trx, { order, quantity: draft.quantity, cashReleased: 0, now });
}

export async function commitFuturesFillTransaction(
  deps: MatcherDeps,
  input: {
    readonly accountId: string;
    readonly orderId: string;
    readonly rules: RuleSet;
    readonly contract: FuturesContract;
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

    const updated = await persistFuturesFill(trx, {
      order,
      draft,
      contract: input.contract,
      rules: input.rules,
      now,
    });
    if (updated === null) return { result: "duplicate", userId: null, status: null };
    return { result: "filled", userId: account.userId, status: updated.status as OrderStatus };
  });
}
