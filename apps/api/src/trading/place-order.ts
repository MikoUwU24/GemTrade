import { randomUUID } from "node:crypto";

import { type AccountKind, type Order, type OrderPlaceBody, seasonStatus } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  basePolicy,
  derivativesPolicy,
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
  loadLastTradingDate,
  loadPriceLimits,
  loadTradableInstrument,
  lockAccount,
  postJournal,
  readBalances,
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
    accountId,
    orderId,
    symbol: instrument.symbol,
    side: draft.side,
    quantity: draft.quantity,
    holdCash: check.holdCash,
    tradingDate,
    now,
  });
  return toOrderDto(inserted);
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

async function assertSeasonRunningForOrder(
  trx: Transaction<DB>,
  seasonId: string | null,
  tradingDate: string,
): Promise<void> {
  if (seasonId === null) {
    throw new ProblemError(HTTP_CONFLICT, "SEASON_NOT_RUNNING", "Competition account is not linked to a season.");
  }
  const season = await trx
    .selectFrom("seasons")
    .select(["starts_on", "ends_on", "cancelled_at"])
    .where("id", "=", seasonId)
    .executeTakeFirst();
  const status =
    season === undefined
      ? "unknown"
      : seasonStatus(
          {
            startsOn: season.starts_on,
            endsOn: season.ends_on,
            cancelledAt: season.cancelled_at === null ? null : season.cancelled_at.toISOString(),
          },
          tradingDate,
        );
  if (status !== "running") {
    throw new ProblemError(
      HTTP_CONFLICT,
      "SEASON_NOT_RUNNING",
      `Season ${seasonId} is not running (status: ${status}); orders are allowed only during a running season.`,
    );
  }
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
    if (account.status !== "active") {
      throw new ProblemError(HTTP_CONFLICT, "ACCOUNT_STATUS_INACTIVE", `Account ${accountId} is ${account.status}.`);
    }
    if (account.purpose === "competition") {
      await assertSeasonRunningForOrder(trx, account.seasonId, tradingDate);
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
        : await insertAndHoldOrder(trx, { accountId, body, ...prefetched.value, fingerprint, now, tradingDate });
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
