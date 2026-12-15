import type { Order, OrderReplaceBody, OrderSide } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { orderRequestFingerprint, tradingDateOf } from "@gemtrade/trading-core";
import {
  AccountLockTimeout, closeOrder, findOrderByClientId, lockAccount, lockAccountOrder,
  type LockedAccount, type OrderRow, placeBaseOrderInTx, type PlaceBaseOrderResult,
  placeFuturesOrderInTx, reparentConditionalOrders,
} from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

import { ProblemError } from "../problem.js";
import { loadOrderContext, prefetchAccountMarks } from "./place-order.js";
import { publishOrderChanged, publishOrderPlaced } from "./publish.js";
import type { TradingDeps } from "./trading-deps.js";
import { toOrderDto } from "./views.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;
const UNSUPPORTED_REPLACE_MESSAGE = "Drag-to-reprice is not available on international accounts; cancel and place a new order.";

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

async function placeReplacement(
  trx: Transaction<DB>,
  input: {
    readonly deps: TradingDeps;
    readonly account: LockedAccount;
    readonly old: OrderRow;
    readonly body: OrderReplaceBody;
    readonly fingerprint: string;
    readonly now: Date;
    readonly tradingDate: string;
  },
): Promise<PlaceBaseOrderResult> {
  const { deps, account, old, body, fingerprint, now, tradingDate } = input;
  const accountKind = account.kind === "derivatives" ? "derivatives" : "base";
  const context = await loadOrderContext(deps, {
    symbol: old.symbol, tradingDate, accountKind, unresolvedAlias: false, now,
  });
  if (context.kind !== "vn") {
    throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_REPLACE_UNSUPPORTED", UNSUPPORTED_REPLACE_MESSAGE);
  }
  const draft = {
    clientOrderId: body.clientOrderId,
    side: old.side as OrderSide,
    type: "LO" as const,
    quantity: old.qty,
    limitPrice: body.limitPrice,
  };
  if (account.kind === "derivatives") {
    // Marks are read after the account lock so the margin check sees the positions the cancel left behind.
    const marks = await prefetchAccountMarks(deps, { accountId: account.id, accountKind: "derivatives", tradingDate });
    return placeFuturesOrderInTx(trx, {
      account, draft, context, fingerprint, now, tradingDate, marks, requestedSymbol: old.requested_symbol, origin: "user",
    });
  }
  return placeBaseOrderInTx(trx, { account, draft, context, fingerprint, now, tradingDate, origin: "user" });
}

export async function replaceOrder(
  deps: TradingDeps, request: ReplaceRequest,
): Promise<{ readonly order: Order; readonly created: boolean }> {
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now);
  const outcome = await deps.db.transaction().execute(async (trx) => {
    const account = await lockAccountOrThrow(trx, request.accountId);
    if (account.kind !== "base" && account.kind !== "derivatives") {
      throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_REPLACE_UNSUPPORTED", UNSUPPORTED_REPLACE_MESSAGE);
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
    const placed = await placeReplacement(trx, {
      deps, account, old, body: request.body, fingerprint, now, tradingDate,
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
