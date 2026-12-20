import {
  type AccountKind,
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  isInternationalMarket,
  MARKET_TIME_ZONE,
  type Order,
  type OrderPlaceBody,
  type OrderSide,
  type OrderType,
  quoteUnitsOf,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  type IntlMarketLimits,
  orderRequestFingerprint,
  type PriceLimits,
  type RuleSet,
  tradingDateOf,
} from "@gemtrade/trading-core";
import {
  AccountLockTimeout,
  type AnyInternationalPolicy,
  checkAccountCanTrade,
  type ConditionalOrderRow,
  findConditionalOrdersByRequest,
  findOrderByClientId,
  insertConditionalOrders,
  loadLastTradingDate,
  loadPriceLimits,
  loadTradableInstrument,
  type LoadedInstrument,
  lockAccount,
  type LockedAccount,
  placeBaseOrderInTx,
  placeInternationalOrderInTx,
  resolveFuturesAlias,
} from "@gemtrade/trading-store";
import type { Kysely, Transaction } from "kysely";

import { readMarketStatus, readSymbolFreshnessClass } from "../market/freshness.js";
import { assertVnInstrument } from "../market/guards.js";
import { ProblemError } from "../problem.js";
import {
  assertConditionalAccount,
  assertConditionalCapacity,
  assertValidDraft,
  buildConditionalRows,
  conditionalExpiryDate,
  futuresConditionalExpiryDate,
  legsOf,
} from "./conditional-orders.js";
import { policyForAccount } from "./international-account.js";
import {
  asIntlRuleMarket,
  internationalTimeZoneOf,
  loadIntlOrderLimits,
  MARKET_LABEL,
  policyForInternationalInstrument,
} from "./international-market.js";
import { marketPhase } from "./market-phase.js";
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

interface LoadOrderContextInput {
  readonly symbol: string;
  readonly tradingDate: string;
  readonly accountKind: AccountKind;
  readonly unresolvedAlias: boolean;
  readonly now?: Date;
  readonly side?: OrderSide;
  readonly orderType?: OrderType;
}

interface InternationalOrderPrefetch {
  readonly kind: "international";
  readonly instrument: LoadedInstrument;
  readonly rules: RuleSet;
  readonly phase: Awaited<ReturnType<typeof marketPhase>>;
  readonly limits: IntlMarketLimits;
  readonly policy: AnyInternationalPolicy;
}

interface VnOrderPrefetch {
  readonly kind: "vn";
  readonly instrument: LoadedInstrument;
  readonly rules: RuleSet;
  readonly phase: Awaited<ReturnType<typeof marketPhase>>;
  readonly limits: PriceLimits;
}

type OrderContext = VnOrderPrefetch | InternationalOrderPrefetch;

type InternationalInstrument = LoadedInstrument & { readonly market: InternationalMarket };

async function assertBasketForBuy(
  db: Kysely<DB>,
  input: { readonly instrument: InternationalInstrument; readonly side: OrderSide },
): Promise<void> {
  if (input.side !== "buy") return;
  const { symbol, market } = input.instrument;
  const group = INTERNATIONAL_MARKETS[market].universeGroup;
  const member = await db
    .selectFrom("instrument_groups")
    .select("symbol")
    .where("code", "=", group)
    .where("symbol", "=", symbol)
    .executeTakeFirst();
  if (member === undefined) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_INSTRUMENT_OUT_OF_BASKET",
      `Instrument ${symbol} is outside the ${group} basket; only sells of held positions are allowed.`,
    );
  }
}

function assertHealthGates(input: {
  readonly instrument: InternationalInstrument;
  readonly phase: Awaited<ReturnType<typeof marketPhase>>;
  readonly marketStatus: Awaited<ReturnType<typeof readMarketStatus>>;
  readonly freshnessClass: Awaited<ReturnType<typeof readSymbolFreshnessClass>>;
}): void {
  const { symbol, market } = input.instrument;
  const label = MARKET_LABEL[market];
  if (input.phase !== "CONT") {
    throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_SESSION_CLOSED", `${label} market session is closed (${input.phase}).`);
  }
  if (input.marketStatus === "degraded") {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_MARKET_DEGRADED",
      `${label} market data feed is degraded; new orders are temporarily rejected.`,
    );
  }
  if (input.freshnessClass === "lost") {
    throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_PRICE_LOST", `Price feed for ${symbol} is lost; order rejected.`);
  }
}

async function orderLimitsFor(
  deps: TradingDeps,
  input: {
    readonly instrument: InternationalInstrument;
    readonly tradingDate: string;
    readonly rules: RuleSet;
    readonly latestClose: number | null;
  },
): Promise<IntlMarketLimits> {
  const ruleMarket = asIntlRuleMarket(input.instrument.market);
  if (ruleMarket === null) return { ref: input.latestClose ?? 0 };
  return loadIntlOrderLimits(deps.db, {
    symbol: input.instrument.symbol,
    market: ruleMarket,
    tradingDate: input.tradingDate,
    rules: input.rules,
    latestClose: input.latestClose,
  });
}

async function loadInternationalOrderContext(
  deps: TradingDeps,
  input: {
    readonly instrument: InternationalInstrument;
    readonly tradingDate: string;
    readonly now: Date;
    readonly side: OrderSide;
    readonly orderType: OrderType;
  },
): Promise<InternationalOrderPrefetch> {
  const { instrument, tradingDate, now, side, orderType } = input;
  const phaseDeps = { db: deps.db, redis: deps.redis, log: deps.log };
  const [rules, phase, marketStatus, freshnessClass, latestPrice] = await Promise.all([
    deps.rules.forDate(tradingDate),
    marketPhase(phaseDeps, { market: instrument.market, exchange: instrument.exchange, now }),
    readMarketStatus(phaseDeps, { market: instrument.market, now }),
    readSymbolFreshnessClass(deps.redis, instrument.symbol, deps.log),
    deps.db.selectFrom("latest_prices").select("close").where("symbol", "=", instrument.symbol).executeTakeFirst(),
  ]);

  assertHealthGates({ instrument, phase, marketStatus, freshnessClass });
  await assertBasketForBuy(deps.db, { instrument, side });

  const latestClose = latestPrice?.close ?? null;
  if (orderType === "MKT" && (latestClose === null || latestClose <= 0)) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_PRICE_LOST", `No latest price available for ${instrument.symbol}; MKT order rejected.`);
  }
  const limits = await orderLimitsFor(deps, { instrument, tradingDate, rules, latestClose });
  const policy = policyForInternationalInstrument(instrument);
  return { kind: "international", instrument, rules, phase, limits, policy };
}

function isInternationalInstrument(instrument: LoadedInstrument): instrument is InternationalInstrument {
  return isInternationalMarket(instrument.market);
}

function assertAccountMarketCompatibility(accountKind: AccountKind, instrument: LoadedInstrument): void {
  if (accountKind !== "international") {
    assertVnInstrument(instrument);
    return;
  }
  if (!isInternationalInstrument(instrument)) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "INSTRUMENT_MARKET_UNSUPPORTED",
      `Instrument ${instrument.symbol} is in market "${instrument.market}"; international accounts trade non-VN instruments only.`,
    );
  }
}

async function loadVnOrderContext(
  deps: TradingDeps,
  input: { readonly instrument: LoadedInstrument; readonly tradingDate: string; readonly now: Date },
): Promise<VnOrderPrefetch> {
  const { instrument, tradingDate, now } = input;
  const phaseMarket = instrument.kind === "future" ? "DERIVATIVES" : instrument.exchange;
  const [rules, phase] = await Promise.all([
    deps.rules.forDate(tradingDate),
    marketPhase({ db: deps.db, redis: deps.redis, log: deps.log }, { market: "vn", exchange: phaseMarket, now }),
  ]);
  const limits = await loadPriceLimits(deps.db, { instrument, tradingDate, rules });
  if (limits === null) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_PRICE_LIMITS_UNAVAILABLE",
      `Price limits are unavailable for ${instrument.symbol} on ${tradingDate}.`,
    );
  }
  return { kind: "vn", instrument, rules, phase, limits };
}

export async function loadOrderContext(
  deps: TradingDeps,
  input: LoadOrderContextInput,
): Promise<OrderContext> {
  if (input.unresolvedAlias) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_CONTRACT_UNRESOLVED", `No live futures contract for ${input.symbol} on ${input.tradingDate}.`);
  }
  const instrument = await loadTradableInstrument(deps.db, input.symbol);
  if (instrument === undefined) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "UNKNOWN_SYMBOL", `Unknown symbol ${input.symbol}.`);
  }
  assertAccountMarketCompatibility(input.accountKind, instrument);

  const policy = policyForAccount(input.accountKind, {
    currency: isInternationalMarket(instrument.market) ? quoteUnitsOf(instrument.symbol).currency : "VND",
  });
  const lastTradingDate = await loadLastTradingDate(deps.db, instrument.symbol);
  const pastLastTradingDate = lastTradingDate !== null && input.tradingDate > lastTradingDate;
  if (!policy.allowsInstrument(instrument.kind) || instrument.status !== "listed" || instrument.exchange === "INDEX" || pastLastTradingDate) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_INSTRUMENT_NOT_TRADABLE", `Instrument ${instrument.symbol} is not tradable.`);
  }

  const now = input.now ?? deps.marketClock();
  if (input.accountKind === "international" && isInternationalInstrument(instrument)) {
    return loadInternationalOrderContext(deps, {
      instrument,
      tradingDate: input.tradingDate,
      now,
      side: input.side ?? "buy",
      orderType: input.orderType ?? "LO",
    });
  }
  return loadVnOrderContext(deps, { instrument, tradingDate: input.tradingDate, now });
}

type SettledContext =
  | { readonly ok: true; readonly value: OrderContext }
  | { readonly ok: false; readonly error: unknown };

async function prefetchOrderContext(
  deps: TradingDeps,
  input: LoadOrderContextInput,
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
    readonly context: VnOrderPrefetch;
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

async function insertInternationalOrder(
  trx: Transaction<DB>,
  input: {
    readonly account: LockedAccount;
    readonly body: OrderPlaceBody;
    readonly context: InternationalOrderPrefetch;
    readonly fingerprint: string;
    readonly now: Date;
    readonly tradingDate: string;
  },
): Promise<Order> {
  const { body } = input;
  const result = await placeInternationalOrderInTx(trx, {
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
  });
  if (!result.ok) throw new ProblemError(result.status, result.code, result.detail);
  return toOrderDto(result.order);
}

function exitSideOf(parentSide: OrderSide): OrderSide {
  return parentSide === "buy" ? "sell" : "buy";
}

/**
 * R3 / FR1: exits attached to an order are created in the parent's transaction with `parent_order_id`;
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
  const side = exitSideOf(body.side);
  assertValidDraft({ legs, instrument: context.instrument, rules: context.rules, side });
  await assertConditionalCapacity(trx, { accountId: account.id, newLegs: legs.length });
  const rows = await insertConditionalOrders(
    trx,
    buildConditionalRows({
      accountId: account.id,
      clientRequestId: body.clientOrderId,
      symbol: order.symbol,
      side,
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
  assertConditionalAccount(account);
  // R3: base exits protect a bought stock; FR1: a futures order of either side can carry exits.
  if (account.kind === "base" && body.side !== "buy") {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "CONDITIONAL_ACCOUNT_KIND",
      "Stop-loss / take-profit exits can be attached to buy orders only; place a standalone conditional order for a position.",
    );
  }
}

async function exitsExpiryFor(
  deps: TradingDeps,
  input: { readonly accountKind: AccountKind; readonly tradingDate: string; readonly symbol: string },
): Promise<string> {
  if (input.accountKind === "derivatives") {
    return futuresConditionalExpiryDate(deps.db, { tradingDate: input.tradingDate, symbol: input.symbol });
  }
  return conditionalExpiryDate(deps.db, input.tradingDate);
}

export async function prefetchAccountMarks(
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

async function dispatchInsertOrder(
  trx: Transaction<DB>,
  input: {
    readonly account: LockedAccount;
    readonly body: OrderPlaceBody;
    readonly context: OrderContext;
    readonly fingerprint: string;
    readonly now: Date;
    readonly tradingDate: string;
    readonly marks: ReadonlyMap<string, number>;
    readonly requestedSymbol: string | null;
  },
): Promise<Order> {
  const { account, body, context, fingerprint, now, tradingDate, marks, requestedSymbol } = input;
  if (context.kind === "international") {
    return insertInternationalOrder(trx, { account, body, context, fingerprint, now, tradingDate });
  }
  if (account.kind === "derivatives") {
    return insertFuturesOrder(trx, {
      account,
      body,
      ...context,
      fingerprint,
      now,
      tradingDate,
      marks,
      requestedSymbol,
    });
  }
  return insertBaseOrder(trx, { account, body, context, fingerprint, now, tradingDate });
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
    const order = await dispatchInsertOrder(trx, {
      account, body, context: prefetched.value, fingerprint, now, tradingDate, marks, requestedSymbol,
    });
    if (exitsExpireOn === null) return { order, created: true };
    const exitConditionalOrderIds = await insertAttachedExits(trx, {
      account, body, order, context: prefetched.value, now, expiresOn: exitsExpireOn,
    });
    return { order: { ...order, exitConditionalOrderIds }, created: true };
  });
}

export async function placeOrder(
  deps: TradingDeps,
  request: PlaceOrderRequest,
): Promise<{ readonly order: Order; readonly created: boolean }> {
  const now = deps.marketClock();
  const { body, accountId, accountKind, userId } = request;
  const tradingDate = tradingDateOf(
    now,
    accountKind === "international" ? internationalTimeZoneOf(body.symbol) : MARKET_TIME_ZONE.vn,
  );
  const resolved = await resolveFuturesAlias(deps.db, { symbol: body.symbol, tradingDate });
  const orderSymbol = resolved?.contract ?? body.symbol;
  const fingerprint = orderRequestFingerprint({
    symbol: orderSymbol, side: body.side, type: body.type, quantity: body.quantity, limitPrice: body.limitPrice ?? null,
  });

  const [prefetched, marks] = await Promise.all([
    prefetchOrderContext(deps, {
      symbol: orderSymbol, tradingDate, accountKind, unresolvedAlias: resolved === null,
      now, side: body.side, orderType: body.type,
    }),
    prefetchAccountMarks(deps, { accountId, accountKind, tradingDate }),
  ]);

  const exitsExpireOn =
    body.exits === undefined
      ? null
      : await exitsExpiryFor(deps, { accountKind, tradingDate, symbol: orderSymbol });
  const outcome = await executePlaceOrderTx(deps.db, {
    accountId, body, fingerprint, prefetched, now, tradingDate, marks,
    requestedSymbol: resolved?.alias ?? null, exitsExpireOn,
  });

  if (outcome.created) {
    await publishOrderPlaced({
      redis: deps.redis, userId, orderId: outcome.order.id, status: outcome.order.status, log: deps.log,
    });
  }
  return outcome;
}
