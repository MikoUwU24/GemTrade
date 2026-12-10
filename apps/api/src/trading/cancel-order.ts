import type { Order } from "@gemtrade/contracts";
import { AccountLockTimeout, closeOrder, lockAccount, lockAccountOrder } from "@gemtrade/trading-store";

import { ProblemError } from "../problem.js";
import type { TradingDeps } from "./trading-deps.js";
import { publishOrderChanged } from "./publish.js";
import { toOrderDto } from "./views.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;

export async function cancelOrder(
  deps: TradingDeps,
  request: { readonly accountId: string; readonly orderId: string; readonly userId: string },
): Promise<Order> {
  const now = deps.marketClock();
  const result = await deps.db.transaction().execute(async (trx) => {
    try {
      await lockAccount(trx, request.accountId);
    } catch (error) {
      if (error instanceof AccountLockTimeout) {
        throw new ProblemError(
          HTTP_SERVICE_UNAVAILABLE,
          "ACCOUNT_LOCK_TIMEOUT",
          "The account is busy; retry in a few seconds.",
        );
      }
      throw error;
    }

    const order = await lockAccountOrder(trx, { accountId: request.accountId, orderId: request.orderId });
    if (order === undefined) {
      throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Order ${request.orderId} not found.`);
    }
    if (order.status === "cancelled") {
      return { order: toOrderDto(order), changed: false };
    }
    if (order.status === "filled" || order.status === "expired") {
      throw new ProblemError(
        HTTP_CONFLICT,
        "ORDER_STATUS_NOT_CANCELLABLE",
        `Order ${request.orderId} is ${order.status} and cannot be cancelled.`,
      );
    }

    const updated = await closeOrder(trx, { order, status: "cancelled", now });
    return { order: toOrderDto(updated), changed: true };
  });

  if (result.changed) {
    await publishOrderChanged({
      redis: deps.redis,
      userId: request.userId,
      orderId: result.order.id,
      status: result.order.status,
      log: deps.log,
    });
  }
  return result.order;
}
