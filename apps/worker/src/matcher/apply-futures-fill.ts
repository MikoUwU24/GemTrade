import type { OrderSide, OrderStatus } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { derivativesPolicy, type FillDraft, type FuturesContract, type RuleSet } from "@gemtrade/trading-core";
import {
  insertFill,
  loadFuturesContract,
  lockAccount,
  lockFuturesPosition,
  lockOrder,
  type OrderRow,
  postJournal,
  recordFillOnOrder,
  saveFuturesPositionPrices,
} from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

import { recordOrderFilledNotification } from "./fill-notification.js";
import type { FillTxOutcome, MatcherDeps } from "./matcher-deps.js";

const EMPTY_FILL_META = { userId: null, status: null, notificationId: null } as const;

/**
 * A listed future without `future_details` cannot be valued; the order stays open and the
 * gap is logged so an operator can repair the reference data instead of it waiting silently.
 */
export async function loadFuturesContractOrWarn(
  deps: Pick<MatcherDeps, "db" | "log">,
  input: { readonly orderId: string; readonly symbol: string },
): Promise<FuturesContract | undefined> {
  const contract = await loadFuturesContract(deps.db, input.symbol);
  if (contract === undefined) {
    deps.log.warn(
      { orderId: input.orderId, symbol: input.symbol },
      "futures fill skipped: future_details row missing; order stays open until the contract is repaired",
    );
  }
  return contract;
}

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
): Promise<FillTxOutcome> {
  const now = deps.now();
  return deps.db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, input.accountId);
    const order = await lockOrder(trx, input.orderId);
    if (order === undefined || (order.status !== "open" && order.status !== "partially_filled")) {
      return { result: "closed", ...EMPTY_FILL_META };
    }
    const draft = input.computeDraft(order);
    if (draft === null) return { result: "no_match", ...EMPTY_FILL_META };

    const updated = await persistFuturesFill(trx, {
      order,
      draft,
      contract: input.contract,
      rules: input.rules,
      now,
    });
    if (updated === null) return { result: "duplicate", ...EMPTY_FILL_META };
    const notificationId = await recordOrderFilledNotification(trx, {
      userId: account.userId,
      order: updated,
      barTs: new Date(draft.barStartMs),
      fillPrice: draft.price,
      now,
    });
    return { result: "filled", userId: account.userId, status: updated.status as OrderStatus, notificationId };
  });
}
