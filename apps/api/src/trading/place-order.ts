import type { AccountKind, Order, OrderPlaceBody } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { basePolicy, derivativesPolicy, orderRequestFingerprint, tradingDateOf } from "@gemtrade/trading-core";
import {
  AccountLockTimeout,
  checkAccountCanTrade,
  findOrderByClientId,
  loadLastTradingDate,
  loadPriceLimits,
  loadTradableInstrument,
  lockAccount,
  type LockedAccount,
  placeBaseOrderInTx,
  resolveFuturesAlias,
} from "@gemtrade/trading-store";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely, Transaction } from "kysely";

import { ProblemError } from "../problem.js";
import { readMarketPhase } from "./market-phase.js";
import { listOpenFuturesSymbols, readFuturesMarks } from "./marks.js";
import { insertFuturesOrder } from "./place-futures-order.js";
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

async function loadOrderContext(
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
  },
): Promise<{ readonly order: Order; readonly created: boolean }> {
  const { accountId, body, fingerprint, prefetched, now, tradingDate, marks, requestedSymbol } = context;
  return db.transaction().execute(async (trx) => {
    const account = await lockAccountOrThrow(trx, accountId);
    const accountIssue = await checkAccountCanTrade(trx, { account, tradingDate });
    if (accountIssue !== null) throw new ProblemError(accountIssue.status, accountIssue.code, accountIssue.detail);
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
    return { order, created: true };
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

  const outcome = await executePlaceOrderTx(deps.db, {
    accountId,
    body,
    fingerprint,
    prefetched,
    now,
    tradingDate,
    marks,
    requestedSymbol,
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
