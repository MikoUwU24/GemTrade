import type { AccountKind, Order, OrderPlaceBody } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { basePolicy, derivativesPolicy, orderRequestFingerprint, tradingDateOf } from "@gemtrade/trading-core";
import {
  AccountLockTimeout,
  checkAccountCanTrade,
  type ConditionalOrderRow,
  findConditionalOrdersByRequest,
  findOrderByClientId,
  insertConditionalOrders,
  loadLastTradingDate,
  loadPriceLimits,
  loadTradableInstrument,
  lockAccount,
  type LockedAccount,
  placeBaseOrderInTx,
  resolveFuturesAlias,
} from "@gemtrade/trading-store";
import type { Kysely, Transaction } from "kysely";

import { assertVnInstrument } from "../market/guards.js";
import { ProblemError } from "../problem.js";
import {
  assertBaseAccount,
  assertConditionalCapacity,
  assertValidDraft,
  buildConditionalRows,
  conditionalExpiryDate,
  legsOf,
} from "./conditional-orders.js";
import { readMarketPhase } from "./market-phase.js";
import { listOpenFuturesSymbols, readFuturesMarks } from "./marks.js";
import { insertFuturesOrder } from "./place-futures-order.js";
import { publishOrderPlaced } from "./publish.js";
import type { TradingDeps } from "./trading-deps.js";
import { toOrderDto } from "./views.js";

const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;

export interface PlaceOrderRequest {
  readonly accountId: string;
  readonly accountKind: AccountKind;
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

export async function loadOrderContext(
  deps: TradingDeps,
  input: { readonly symbol: string; readonly tradingDate: string; readonly accountKind: AccountKind; readonly unresolvedAlias: boolean },
) {
  if (input.unresolvedAlias) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_CONTRACT_UNRESOLVED",
      `No live futures contract for ${input.symbol} on ${input.tradingDate}.`,
    );
  }
  const instrument = await loadTradableInstrument(deps.db, input.symbol);
  if (instrument === undefined) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "UNKNOWN_SYMBOL", `Unknown symbol ${input.symbol}.`);
  }
  if (input.accountKind !== "international") {
    assertVnInstrument(instrument);
  }
  const policyAllows =
    input.accountKind === "derivatives"
      ? derivativesPolicy.allowsInstrument(instrument.kind)
      : basePolicy.allowsInstrument(instrument.kind);
  const lastTradingDate = await loadLastTradingDate(deps.db, instrument.symbol);
  const pastLastTradingDate = lastTradingDate !== null && input.tradingDate > lastTradingDate;
  if (!policyAllows || instrument.status !== "listed" || instrument.exchange === "INDEX" || pastLastTradingDate) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_INSTRUMENT_NOT_TRADABLE",
      `Instrument ${instrument.symbol} is not tradable.`,
    );
  }
  const phaseMarket = instrument.kind === "future" ? "DERIVATIVES" : instrument.exchange;
  const [rules, phase] = await Promise.all([
    deps.rules.forDate(input.tradingDate),
    readMarketPhase(deps.redis, phaseMarket, deps.log),
  ]);
  const limits = await loadPriceLimits(deps.db, { instrument, tradingDate: input.tradingDate, rules });
  if (limits === null) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_PRICE_LIMITS_UNAVAILABLE",
      `Price limits are unavailable for ${instrument.symbol} on ${input.tradingDate}.`,
    );
  }
  return { instrument, rules, phase, limits };
}

type OrderContext = Awaited<ReturnType<typeof loadOrderContext>>;
type SettledContext =
  | { readonly ok: true; readonly value: OrderContext }
  | { readonly ok: false; readonly error: unknown };

async function prefetchOrderContext(
  deps: TradingDeps,
  input: { readonly symbol: string; readonly tradingDate: string; readonly accountKind: AccountKind; readonly unresolvedAlias: boolean },
): Promise<SettledContext> {
  try {
    return { ok: true, value: await loadOrderContext(deps, input) };
  } catch (error) {
    return { ok: false, error };
  }
}

async function insertBaseOrder(
  trx: Transaction<DB>,
  input: {
    readonly account: LockedAccount;
    readonly body: OrderPlaceBody;
    readonly context: OrderContext;
    readonly fingerprint: string;
    readonly now: Date;
    readonly tradingDate: string;
  },
): Promise<Order> {
  const { body } = input;
  const result = await placeBaseOrderInTx(trx, {
    account: input.account,
    draft: {
      clientOrderId: body.clientOrderId,
      side: body.side,
      type: body.type,
      quantity: body.quantity,
      limitPrice: body.limitPrice ?? null,
    },
    context: input.context,
    fingerprint: input.fingerprint,
    now: input.now,
    tradingDate: input.tradingDate,
    origin: "user",
  });
  if (!result.ok) throw new ProblemError(result.status, result.code, result.detail);
  return toOrderDto(result.order);
}

/**
 * R3: exits attached to a buy are created in the parent's transaction with `parent_order_id`;
 * no position check (the parent has not filled yet). Any failure rolls the parent back too.
 */
async function insertAttachedExits(
  trx: Transaction<DB>,
  input: {
    readonly account: LockedAccount;
    readonly body: OrderPlaceBody;
    readonly order: Order;
    readonly context: OrderContext;
    readonly now: Date;
    readonly expiresOn: string;
  },
): Promise<string[]> {
  const { account, body, order, context } = input;
  const legs = legsOf(body.exits ?? {});
  if (legs.length === 0) return [];
  assertValidDraft({ legs, instrument: context.instrument, rules: context.rules });
  await assertConditionalCapacity(trx, { accountId: account.id, newLegs: legs.length });
  const rows = await insertConditionalOrders(
    trx,
    buildConditionalRows({
      accountId: account.id,
      clientRequestId: body.clientOrderId,
      symbol: order.symbol,
      quantity: body.quantity,
      legs,
      parentOrderId: order.id,
      now: input.now,
      expiresOn: input.expiresOn,
    }),
  );
  return rows.map((row) => row.id);
}

function assertExitsAllowed(account: LockedAccount, body: OrderPlaceBody): void {
  if (body.exits === undefined) return;
  assertBaseAccount(account);
  if (body.side !== "buy") {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "CONDITIONAL_ACCOUNT_KIND",
      "Stop-loss / take-profit exits can be attached to buy orders only; place a standalone conditional order for a position.",
    );
  }
}

async function prefetchAccountMarks(
  deps: TradingDeps,
  input: { readonly accountId: string; readonly accountKind: AccountKind; readonly tradingDate: string },
): Promise<ReadonlyMap<string, number>> {
  if (input.accountKind !== "derivatives") {
    return new Map();
  }
  const symbols = await listOpenFuturesSymbols(deps.db, input.accountId);
  return readFuturesMarks(deps, { symbols, tradingDate: input.tradingDate });
}

/** Same clientOrderId + fingerprint returns the stored order (with its attached exits); a different body is 409. */
async function findReplayedOrder(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly body: OrderPlaceBody; readonly fingerprint: string },
): Promise<Order | undefined> {
  const { accountId, body, fingerprint } = input;
  const existing = await findOrderByClientId(trx, { accountId, clientOrderId: body.clientOrderId });
  if (existing === undefined) return undefined;
  if (existing.request_fingerprint !== fingerprint) {
    throw new ProblemError(
      HTTP_CONFLICT,
      "ORDER_IDEMPOTENCY_KEY_REUSED",
      `clientOrderId ${body.clientOrderId} was already used for a different order (${existing.request_fingerprint}); send a new clientOrderId.`,
    );
  }
  const stored = await findConditionalOrdersByRequest(trx, { accountId, clientRequestId: body.clientOrderId });
  const exits = stored.filter((row) => row.parent_order_id === existing.id);
  if (!sameExits(exits, body.exits === undefined ? [] : legsOf(body.exits))) {
    throw new ProblemError(
      HTTP_CONFLICT,
      "ORDER_IDEMPOTENCY_KEY_REUSED",
      `clientOrderId ${body.clientOrderId} was already used with different stop-loss / take-profit exits; send a new clientOrderId.`,
    );
  }
  const order = toOrderDto(existing);
  if (body.exits === undefined) return order;
  return { ...order, exitConditionalOrderIds: exits.map((row) => row.id) };
}

/** The exits of a replay must match what the first request stored (both sorted stop_loss first). */
function sameExits(
  stored: readonly Pick<ConditionalOrderRow, "kind" | "trigger_price" | "order_type" | "limit_price">[],
  legs: ReturnType<typeof legsOf>,
): boolean {
  return (
    stored.length === legs.length &&
    stored.every((row, index) => {
      const draft = legs[index];
      return (
        draft !== undefined &&
        row.kind === draft.kind &&
        row.trigger_price === draft.leg.triggerPrice &&
        row.order_type === draft.leg.orderType &&
        row.limit_price === (draft.leg.limitPrice ?? null)
      );
    })
  );
}

async function executePlaceOrderTx(
  db: Kysely<DB>,
  context: {
    readonly accountId: string;
    readonly body: OrderPlaceBody;
    readonly fingerprint: string;
    readonly prefetched: Awaited<ReturnType<typeof prefetchOrderContext>>;
    readonly now: Date;
    readonly tradingDate: string;
    readonly marks: ReadonlyMap<string, number>;
    readonly requestedSymbol: string | null;
    readonly exitsExpireOn: string | null;
  },
): Promise<{ readonly order: Order; readonly created: boolean }> {
  const { accountId, body, fingerprint, prefetched, now, tradingDate, marks, requestedSymbol, exitsExpireOn } = context;
  return db.transaction().execute(async (trx) => {
    const account = await lockAccountOrThrow(trx, accountId);
    const accountIssue = await checkAccountCanTrade(trx, { account, tradingDate });
    if (accountIssue !== null) throw new ProblemError(accountIssue.status, accountIssue.code, accountIssue.detail);
    const replayed = await findReplayedOrder(trx, { accountId, body, fingerprint });
    if (replayed !== undefined) return { order: replayed, created: false };
    if (!prefetched.ok) throw prefetched.error;
    assertExitsAllowed(account, body);
    const order =
      account.kind === "derivatives"
        ? await insertFuturesOrder(trx, {
            accountId,
            body,
            ...prefetched.value,
            fingerprint,
            now,
            tradingDate,
            marks,
            requestedSymbol,
          })
        : await insertBaseOrder(trx, { account, body, context: prefetched.value, fingerprint, now, tradingDate });
    if (exitsExpireOn === null) return { order, created: true };
    const exitConditionalOrderIds = await insertAttachedExits(trx, {
      account,
      body,
      order,
      context: prefetched.value,
      now,
      expiresOn: exitsExpireOn,
    });
    return { order: { ...order, exitConditionalOrderIds }, created: true };
  });
}

export async function placeOrder(
  deps: TradingDeps,
  request: PlaceOrderRequest,
): Promise<{ readonly order: Order; readonly created: boolean }> {
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now);
  const { body, accountId, accountKind, userId } = request;
  const resolved = await resolveFuturesAlias(deps.db, { symbol: body.symbol, tradingDate });
  const orderSymbol = resolved?.contract ?? body.symbol;
  const requestedSymbol = resolved?.alias ?? null;
  const fingerprint = orderRequestFingerprint({
    symbol: orderSymbol,
    side: body.side,
    type: body.type,
    quantity: body.quantity,
    limitPrice: body.limitPrice ?? null,
  });

  const [prefetched, marks] = await Promise.all([
    prefetchOrderContext(deps, {
      symbol: orderSymbol,
      tradingDate,
      accountKind,
      unresolvedAlias: resolved === null,
    }),
    prefetchAccountMarks(deps, { accountId, accountKind, tradingDate }),
  ]);

  const exitsExpireOn = body.exits === undefined ? null : await conditionalExpiryDate(deps.db, tradingDate);
  const outcome = await executePlaceOrderTx(deps.db, {
    accountId,
    body,
    fingerprint,
    prefetched,
    now,
    tradingDate,
    marks,
    requestedSymbol,
    exitsExpireOn,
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
