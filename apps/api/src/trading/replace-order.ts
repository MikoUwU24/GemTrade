import type { Order, OrderReplaceBody } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { orderRequestFingerprint, tradingDateOf } from "@gemtrade/trading-core";
import {
  AccountLockTimeout, closeOrder, findOrderByClientId, lockAccount, lockAccountOrder,
  placeBaseOrderInTx, reparentConditionalOrders, type OrderRow,
} from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

import { ProblemError } from "../problem.js";
import { loadOrderContext } from "./place-order.js";
import { publishOrderChanged, publishOrderPlaced } from "./publish.js";
import type { TradingDeps } from "./trading-deps.js";
import { toOrderDto } from "./views.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;

interface ReplaceRequest {
  readonly accountId: string;
  readonly userId: string;
  readonly orderId: string;
  readonly body: OrderReplaceBody;
}

async function lockAccountOrThrow(trx: Transaction<DB>, accountId: string) {
  try {
    return await lockAccount(trx, accountId);
  } catch (error) {
    if (error instanceof AccountLockTimeout) {
      throw new ProblemError(HTTP_SERVICE_UNAVAILABLE, "ACCOUNT_LOCK_TIMEOUT", "The account is busy; retry in a few seconds.");
    }
    throw error;
  }
}

function fingerprintForReplacement(old: OrderRow, limitPrice: number): string {
  const fingerprint = orderRequestFingerprint({
    symbol: old.symbol, side: old.side as "buy" | "sell", type: "LO", quantity: old.qty, limitPrice,
  });
  // The old id binds an idempotency key to one replacement, even if another order has identical terms.
  return `replace:${old.id}:${fingerprint}`;
}

function assertReplaceable(old: OrderRow): void {
  if (old.status !== "open" || old.filled_qty > 0 || old.type !== "LO") {
    throw new ProblemError(
      HTTP_CONFLICT, "ORDER_NOT_REPLACEABLE",
      `Order ${old.id} is ${old.status} with ${String(old.filled_qty)} filled; only an unfilled open LO can be repriced.`,
    );
  }
}

export async function replaceOrder(
  deps: TradingDeps, request: ReplaceRequest,
): Promise<{ readonly order: Order; readonly created: boolean }> {
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now);
  const outcome = await deps.db.transaction().execute(async (trx) => {
    const account = await lockAccountOrThrow(trx, request.accountId);
    if (account.kind !== "base") {
      throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_REPLACE_UNSUPPORTED", "Drag-to-reprice is available on base accounts only; cancel and place a new futures order.");
    }
    const old = await lockAccountOrder(trx, { accountId: account.id, orderId: request.orderId });
    if (old === undefined) throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Order ${request.orderId} not found.`);
    const fingerprint = fingerprintForReplacement(old, request.body.limitPrice);
    const replayed = await findOrderByClientId(trx, { accountId: account.id, clientOrderId: request.body.clientOrderId });
    if (replayed !== undefined) {
      if (old.status !== "cancelled" || replayed.request_fingerprint !== fingerprint) {
        throw new ProblemError(HTTP_CONFLICT, "ORDER_IDEMPOTENCY_KEY_REUSED", "clientOrderId was already used for another replacement or order.");
      }
      return { order: toOrderDto(replayed), created: false, cancelledId: null };
    }
    assertReplaceable(old);
    const cancelled = await closeOrder(trx, { order: old, status: "cancelled", now });
    const context = await loadOrderContext(deps, {
      symbol: old.symbol, tradingDate, accountKind: "base", unresolvedAlias: false, now,
    });
    if (context.kind !== "vn") {
      throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_REPLACE_UNSUPPORTED", "Drag-to-reprice is available on base accounts only.");
    }
    const placed = await placeBaseOrderInTx(trx, {
      account, draft: {
        clientOrderId: request.body.clientOrderId, side: old.side as "buy" | "sell", type: "LO",
        quantity: old.qty, limitPrice: request.body.limitPrice,
      }, context, fingerprint, now, tradingDate, origin: "user",
    });
    if (!placed.ok) throw new ProblemError(placed.status, placed.code, placed.detail);
    await reparentConditionalOrders(trx, { fromOrderId: old.id, toOrderId: placed.order.id, now });
    return { order: toOrderDto(placed.order), created: true, cancelledId: cancelled.id };
  });
  if (outcome.created) {
    await publishOrderChanged({ redis: deps.redis, userId: request.userId, orderId: outcome.cancelledId!, status: "cancelled", log: deps.log });
    await publishOrderPlaced({ redis: deps.redis, userId: request.userId, orderId: outcome.order.id, status: outcome.order.status, log: deps.log });
  }
  return { order: outcome.order, created: outcome.created };
}
