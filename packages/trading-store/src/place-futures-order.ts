import { randomUUID } from "node:crypto";

import type { ProblemCode, SessionPhase } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  derivativesPolicy,
  eligibleFromMs,
  type PriceLimits,
  type RuleSet,
  type TradableInstrument,
} from "@gemtrade/trading-core";
import type { Transaction } from "kysely";

import type { LockedAccount } from "./accounts.js";
import { loadFuturesContract, lockFuturesPosition, readFuturesAccountState } from "./futures.js";
import { insertOrder } from "./orders.js";
import { type BaseOrderDraft, checkAccountCanTrade, type PlaceBaseOrderResult } from "./place-base-order.js";

const HTTP_UNPROCESSABLE = 422;

export interface FuturesOrderContext {
  readonly instrument: TradableInstrument;
  readonly phase: SessionPhase;
  readonly limits: PriceLimits;
  readonly rules: RuleSet;
}

export interface PlaceFuturesOrderInput {
  readonly account: LockedAccount;
  readonly draft: BaseOrderDraft;
  readonly context: FuturesOrderContext;
  readonly fingerprint: string;
  readonly now: Date;
  readonly tradingDate: string;
  readonly marks: ReadonlyMap<string, number>;
  readonly requestedSymbol: string | null;
  readonly origin: "user" | "conditional";
}

function unprocessable(code: ProblemCode, detail: string) {
  return { ok: false, status: HTTP_UNPROCESSABLE, code, detail } as const;
}

/**
 * Checks and places a futures order (BR-46…53) for the API, the replace route and the conditional trigger.
 * Caller holds the account lock inside `trx`; idempotency by client id is the caller's job. No hold journal:
 * futures margin is computed from open orders and positions (`readFuturesAccountState`).
 */
export async function placeFuturesOrderInTx(
  trx: Transaction<DB>,
  input: PlaceFuturesOrderInput,
): Promise<PlaceBaseOrderResult> {
  const { account, draft, context, now, tradingDate } = input;
  const accountIssue = await checkAccountCanTrade(trx, { account, tradingDate });
  if (accountIssue !== null) return accountIssue;

  const { instrument, phase, limits, rules } = context;
  const contract = await loadFuturesContract(trx, instrument.symbol);
  if (contract === undefined) {
    return unprocessable("ORDER_INSTRUMENT_NOT_TRADABLE", `Futures contract ${instrument.symbol} details are missing.`);
  }
  const [position, accountState] = await Promise.all([
    lockFuturesPosition(trx, { accountId: account.id, symbol: instrument.symbol }),
    readFuturesAccountState(trx, { accountId: account.id, marks: input.marks }),
  ]);
  const check = derivativesPolicy.checkOrder({
    draft: { side: draft.side, type: draft.type, quantity: draft.quantity, limitPrice: draft.limitPrice },
    instrument, phase, limits, rules: rules.futures, contract, account: accountState, netQuantity: position.netQuantity,
  });
  if (!check.ok) return unprocessable(check.code, check.detail);

  const order = await insertOrder(trx, {
    id: randomUUID(), account_id: account.id, client_order_id: draft.clientOrderId,
    symbol: instrument.symbol, requested_symbol: input.requestedSymbol, market: "DERIVATIVES",
    side: draft.side, type: draft.type, qty: draft.quantity, limit_price: draft.limitPrice,
    hold_price: null, margin_price: check.marginPrice, held_cash_remaining: 0,
    request_fingerprint: input.fingerprint, placed_at: now, trading_date: tradingDate, origin: input.origin,
    eligible_from: new Date(eligibleFromMs({ placedAtMs: now.getTime(), type: draft.type })),
  });
  return { ok: true, order };
}
