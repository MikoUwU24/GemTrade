import type { Order, OrderPlaceBody, SessionPhase } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { PriceLimits, RuleSet, TradableInstrument } from "@gemtrade/trading-core";
import { type LockedAccount, placeFuturesOrderInTx } from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

import { ProblemError } from "../problem.js";
import { toOrderDto } from "./views.js";

type FuturesOrderInput = {
  readonly account: LockedAccount;
  readonly body: OrderPlaceBody;
  readonly instrument: TradableInstrument;
  readonly phase: SessionPhase;
  readonly limits: PriceLimits;
  readonly rules: RuleSet;
  readonly fingerprint: string;
  readonly now: Date;
  readonly tradingDate: string;
  readonly marks: ReadonlyMap<string, number>;
  readonly requestedSymbol: string | null;
};

export async function insertFuturesOrder(
  trx: Transaction<DB>,
  input: FuturesOrderInput,
): Promise<Order> {
  const { account, body } = input;
  const placed = await placeFuturesOrderInTx(trx, {
    account,
    draft: {
      clientOrderId: body.clientOrderId,
      side: body.side,
      type: body.type,
      quantity: body.quantity,
      limitPrice: body.limitPrice ?? null,
    },
    context: {
      instrument: input.instrument,
      phase: input.phase,
      limits: input.limits,
      rules: input.rules,
    },
    fingerprint: input.fingerprint,
    now: input.now,
    tradingDate: input.tradingDate,
    marks: input.marks,
    requestedSymbol: input.requestedSymbol,
    origin: "user",
  });
  if (!placed.ok) throw new ProblemError(placed.status, placed.code, placed.detail);
  return toOrderDto(placed.order);
}
