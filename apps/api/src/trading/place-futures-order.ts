import { randomUUID } from "node:crypto";

import type { Order, OrderPlaceBody, SessionPhase } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  derivativesPolicy,
  eligibleFromMs,
  type PriceLimits,
  type RuleSet,
  type TradableInstrument,
} from "@gemtrade/trading-core";
import {
  insertOrder,
  loadFuturesContract,
  lockFuturesPosition,
  readFuturesAccountState,
} from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

import { ProblemError } from "../problem.js";
import { toOrderDto } from "./views.js";

const HTTP_UNPROCESSABLE = 422;

type FuturesOrderInput = {
  readonly accountId: string;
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

async function validateFuturesOrder(trx: Transaction<DB>, input: FuturesOrderInput) {
  const { accountId, body, instrument, phase, limits, rules } = input;
  const contract = await loadFuturesContract(trx, instrument.symbol);
  if (contract === undefined) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_INSTRUMENT_NOT_TRADABLE",
      `Futures contract ${instrument.symbol} details are missing.`,
    );
  }
  const [position, accountState] = await Promise.all([
    lockFuturesPosition(trx, { accountId, symbol: instrument.symbol }),
    readFuturesAccountState(trx, { accountId, marks: input.marks }),
  ]);

  const draft = {
    side: body.side,
    type: body.type,
    quantity: body.quantity,
    limitPrice: body.limitPrice ?? null,
  };
  const check = derivativesPolicy.checkOrder({
    draft,
    instrument,
    phase,
    limits,
    rules: rules.futures,
    contract,
    account: accountState,
    netQuantity: position.netQuantity,
  });
  if (!check.ok) {
    throw new ProblemError(HTTP_UNPROCESSABLE, check.code, check.detail);
  }
  return { draft, marginPrice: check.marginPrice };
}

export async function insertFuturesOrder(
  trx: Transaction<DB>,
  input: FuturesOrderInput,
): Promise<Order> {
  const { accountId, body, instrument, fingerprint, now, tradingDate, requestedSymbol } = input;
  const { draft, marginPrice } = await validateFuturesOrder(trx, input);

  const inserted = await insertOrder(trx, {
    id: randomUUID(),
    account_id: accountId,
    client_order_id: body.clientOrderId,
    symbol: instrument.symbol,
    requested_symbol: requestedSymbol,
    market: "DERIVATIVES",
    side: draft.side,
    type: draft.type,
    qty: draft.quantity,
    limit_price: draft.limitPrice,
    hold_price: null,
    margin_price: marginPrice,
    held_cash_remaining: 0,
    request_fingerprint: fingerprint,
    placed_at: now,
    eligible_from: new Date(eligibleFromMs({ placedAtMs: now.getTime(), type: draft.type })),
    trading_date: tradingDate,
  });
  return toOrderDto(inserted);
}
