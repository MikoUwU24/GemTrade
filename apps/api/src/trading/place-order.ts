import { randomUUID } from "node:crypto";

import type { Order, OrderPlaceBody } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  basePolicy,
  eligibleFromMs,
  orderRequestFingerprint,
  type PriceLimits,
  type RuleSet,
  type TradableInstrument,
  tradingDateOf,
} from "@gemtrade/trading-core";
import {
  AccountLockTimeout,
  findOrderByClientId,
  insertOrder,
  loadPriceLimits,
  loadTradableInstrument,
  lockAccount,
  postJournal,
  readBalances,
} from "@gemtrade/trading-store";
import type { FastifyBaseLogger } from "fastify";
import type { Kysely, Transaction } from "kysely";
import type { Redis } from "ioredis";

import { ProblemError } from "../problem.js";
import { readMarketPhase } from "./market-phase.js";
import { publishOrderPlaced } from "./publish.js";
import type { RulesCache } from "./rules-cache.js";
import { toOrderDto } from "./views.js";

const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;

export interface TradingDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly marketClock: () => Date;
  readonly rules: RulesCache;
  readonly log: FastifyBaseLogger;
}

export interface PlaceOrderRequest {
  readonly accountId: string;
  readonly userId: string;
  readonly body: OrderPlaceBody;
}

async function lockAccountOrThrow(trx: Transaction<DB>, accountId: string) {
  try {
    return await lockAccount(trx, accountId);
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
}

async function loadOrderContext(deps: TradingDeps, symbol: string, tradingDate: string) {
  const instrument = await loadTradableInstrument(deps.db, symbol);
  if (instrument === undefined) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "UNKNOWN_SYMBOL", `Unknown symbol ${symbol}.`);
  }
  if (
    !basePolicy.allowsInstrument(instrument.kind) ||
    instrument.status !== "listed" ||
    instrument.exchange === "INDEX"
  ) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_INSTRUMENT_NOT_TRADABLE",
      `Instrument ${instrument.symbol} is not tradable.`,
    );
  }
  const [rules, phase] = await Promise.all([
    deps.rules.forDate(tradingDate),
    readMarketPhase(deps.redis, instrument.exchange, deps.log),
  ]);
  const limits = await loadPriceLimits(deps.db, { instrument, tradingDate, rules });
  if (limits === null) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_PRICE_LIMITS_UNAVAILABLE",
      `Price limits are unavailable for ${instrument.symbol} on ${tradingDate}.`,
    );
  }
  return { instrument, rules, phase, limits };
}

type OrderContext = Awaited<ReturnType<typeof loadOrderContext>>;
type SettledContext = { readonly ok: true; readonly value: OrderContext } | { readonly ok: false; readonly error: unknown };

/**
 * Loads the context outside the account lock (keeps the lock short) but holds
 * a validation error back until the idempotency lookup has run (Ruling 5).
 */
async function prefetchOrderContext(deps: TradingDeps, symbol: string, tradingDate: string): Promise<SettledContext> {
  try {
    return { ok: true, value: await loadOrderContext(deps, symbol, tradingDate) };
  } catch (error) {
    return { ok: false, error };
  }
}

async function postHoldJournal(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly orderId: string;
    readonly symbol: string;
    readonly side: OrderPlaceBody["side"];
    readonly quantity: number;
    readonly holdCash: number;
    readonly tradingDate: string;
    readonly now: Date;
  },
): Promise<void> {
  const postings = basePolicy.holdPostings({
    accountId: input.accountId,
    symbol: input.symbol,
    side: input.side,
    quantity: input.quantity,
    holdCash: input.holdCash,
  });
  if (postings.length === 0) return;
  await postJournal(trx, {
    accountId: input.accountId,
    kind: "order_hold",
    refType: "order",
    refId: input.orderId,
    tradingDate: input.tradingDate,
    occurredAt: input.now,
    idempotencyKey: `hold:${input.orderId}`,
    postings,
  });
}

async function insertAndHoldOrder(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly body: OrderPlaceBody;
    readonly instrument: TradableInstrument;
    readonly phase: Awaited<ReturnType<typeof readMarketPhase>>;
    readonly limits: PriceLimits;
    readonly rules: RuleSet;
    readonly fingerprint: string;
    readonly now: Date;
    readonly tradingDate: string;
  },
): Promise<Order> {
  const { accountId, body, instrument, phase, limits, rules, fingerprint, now, tradingDate } = input;
  const draft = { side: body.side, type: body.type, quantity: body.quantity, limitPrice: body.limitPrice ?? null };
  const balances = await readBalances(trx, { accountId, symbol: instrument.symbol });
  const check = basePolicy.checkOrder({ draft, instrument, phase, limits, rules, balances });
  if (!check.ok) throw new ProblemError(HTTP_UNPROCESSABLE, check.code, check.detail);
  const orderId = randomUUID();
  const inserted = await insertOrder(trx, {
    id: orderId,
    account_id: accountId,
    client_order_id: body.clientOrderId,
    symbol: instrument.symbol,
    market: instrument.exchange,
    side: draft.side,
    type: draft.type,
    qty: draft.quantity,
    limit_price: draft.limitPrice,
    hold_price: check.holdPrice,
    held_cash_remaining: check.holdCash,
    request_fingerprint: fingerprint,
    placed_at: now,
    eligible_from: new Date(eligibleFromMs({ placedAtMs: now.getTime(), type: draft.type })),
    trading_date: tradingDate,
  });
  await postHoldJournal(trx, {
    accountId, orderId, symbol: instrument.symbol, side: draft.side,
    quantity: draft.quantity, holdCash: check.holdCash, tradingDate, now,
  });
  return toOrderDto(inserted);
}

export async function placeOrder(
  deps: TradingDeps,
  request: PlaceOrderRequest,
): Promise<{ readonly order: Order; readonly created: boolean }> {
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now);
  const { body, accountId, userId } = request;
  const fingerprint = orderRequestFingerprint({
    symbol: body.symbol,
    side: body.side,
    type: body.type,
    quantity: body.quantity,
    limitPrice: body.limitPrice ?? null,
  });
  const prefetched = await prefetchOrderContext(deps, body.symbol, tradingDate);

  const outcome = await deps.db.transaction().execute(async (trx) => {
    const account = await lockAccountOrThrow(trx, accountId);
    if (account.status !== "active") {
      throw new ProblemError(HTTP_CONFLICT, "ACCOUNT_STATUS_INACTIVE", `Account ${accountId} is ${account.status}.`);
    }
    const existing = await findOrderByClientId(trx, { accountId, clientOrderId: body.clientOrderId });
    if (existing !== undefined) {
      if (existing.request_fingerprint === fingerprint) {
        return { order: toOrderDto(existing), created: false };
      }
      throw new ProblemError(
        HTTP_CONFLICT,
        "ORDER_IDEMPOTENCY_KEY_REUSED",
        `clientOrderId ${body.clientOrderId} was already used for a different order (${existing.request_fingerprint}); send a new clientOrderId.`,
      );
    }
    if (!prefetched.ok) throw prefetched.error;
    const order = await insertAndHoldOrder(trx, { accountId, body, ...prefetched.value, fingerprint, now, tradingDate });
    return { order, created: true };
  });

  if (outcome.created) {
    await publishOrderPlaced({
      redis: deps.redis,
      userId,
      orderId: outcome.order.id,
      status: outcome.order.status,
      log: deps.log,
    });
  }
  return outcome;
}
