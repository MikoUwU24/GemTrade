import { type ConditionalOrder, type ConditionalReplaceBody, orderSideSchema } from "@gemtrade/contracts";
import { validateConditionalDraft, tradingDateOf } from "@gemtrade/trading-core";
import { checkAccountCanTrade, loadTradableInstrument, updateConditionalPrices } from "@gemtrade/trading-store";

import { assertVnInstrument } from "../market/guards.js";
import { ProblemError } from "../problem.js";
import { assertConditionalAccount, lockAccountForConditional } from "./conditional-orders.js";
import { publishOrderChanged } from "./publish.js";
import type { TradingDeps } from "./trading-deps.js";
import { toConditionalOrderDto } from "./views.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;

interface ReplaceConditionalRequest {
  readonly accountId: string;
  readonly userId: string;
  readonly conditionalOrderId: string;
  readonly body: ConditionalReplaceBody;
}

export async function replaceConditionalOrder(
  deps: TradingDeps, request: ReplaceConditionalRequest,
): Promise<ConditionalOrder> {
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now);
  const updated = await deps.db.transaction().execute(async (trx) => {
    const account = await lockAccountForConditional(trx, request.accountId);
    assertConditionalAccount(account);
    // The store account check also enforces competition season status before any order edit.
    const accountIssue = await checkAccountCanTrade(trx, { account, tradingDate });
    if (accountIssue !== null) throw new ProblemError(accountIssue.status, accountIssue.code, accountIssue.detail);
    const row = await trx.selectFrom("conditional_orders").selectAll()
      .where("id", "=", request.conditionalOrderId).where("account_id", "=", request.accountId)
      .forUpdate().executeTakeFirst();
    if (row === undefined) throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Conditional order ${request.conditionalOrderId} not found.`);
    if (row.status !== "active") {
      throw new ProblemError(HTTP_CONFLICT, "CONDITIONAL_NOT_ACTIVE", `Conditional order ${row.id} is ${row.status}.`);
    }
    if (row.order_type === "MKT" && request.body.limitPrice !== undefined) {
      throw new ProblemError(HTTP_UNPROCESSABLE, "VALIDATION_FAILED", "A market conditional order cannot have a limit price.");
    }
    const instrument = await loadTradableInstrument(deps.db, row.symbol);
    if (instrument === undefined) throw new ProblemError(HTTP_UNPROCESSABLE, "UNKNOWN_SYMBOL", `Unknown symbol ${row.symbol}.`);
    assertVnInstrument(instrument);
    const rules = await deps.rules.forDate(tradingDate);
    const limitPrice = request.body.limitPrice ?? row.limit_price;
    const siblings = row.oco_group_id === null ? [] : await trx.selectFrom("conditional_orders")
      .select(["kind", "trigger_price", "limit_price"]).where("oco_group_id", "=", row.oco_group_id)
      .where("id", "!=", row.id).where("status", "=", "active").execute();
    const issue = validateConditionalDraft({
      legs: [
        { kind: row.kind as "stop_loss" | "take_profit", triggerPrice: request.body.triggerPrice, limitPrice },
        ...siblings.map((sibling) => ({ kind: sibling.kind as "stop_loss" | "take_profit", triggerPrice: sibling.trigger_price, limitPrice: sibling.limit_price })),
      ],
      instrument,
      rules,
      side: orderSideSchema.parse(row.side),
    });
    if (!issue.ok) throw new ProblemError(HTTP_UNPROCESSABLE, issue.code, issue.detail);
    const changed = await updateConditionalPrices(trx, {
      id: row.id, accountId: request.accountId, triggerPrice: request.body.triggerPrice, limitPrice, now,
    });
    if (changed === undefined) throw new ProblemError(HTTP_CONFLICT, "CONDITIONAL_NOT_ACTIVE", `Conditional order ${row.id} changed while repricing.`);
    return toConditionalOrderDto(changed);
  });
  // Existing user subscribers refresh the chart on order_changed; the conditional id is only a refresh key.
  await publishOrderChanged({ redis: deps.redis, userId: request.userId, orderId: updated.id, status: "open", log: deps.log });
  return updated;
}
