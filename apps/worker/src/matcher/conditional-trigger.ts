import {
  CONDITIONAL_CLIENT_ORDER_PREFIX,
  type ConditionalKind,
  conditionalKindSchema,
  conditionalOrderTypeSchema,
  type NotificationType,
  orderSideSchema,
  type OrderStatus,
  tradeOrderEventSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { insertNotification } from "@gemtrade/notification-store";
import {
  type BarInput,
  conditionalTriggerQuantity,
  isConditionalTriggered,
  orderRequestFingerprint,
  reduceOnlyQuantity,
  settlementGate,
  tradingDateOf,
} from "@gemtrade/trading-core";
import {
  type BaseOrderContext,
  cancelConditionalOrders,
  claimConditionalForTrigger,
  type ConditionalOrderRow,
  isEndedOrderStatus,
  listActiveConditionalsForBar,
  loadPriceLimits,
  loadTradableInstrument,
  type LoadedInstrument,
  lockAccount,
  type LockedAccount,
  lockFuturesPosition,
  markConditionalRejected,
  markConditionalTriggered,
  placeBaseOrderInTx,
  type PlaceBaseOrderResult,
  placeFuturesOrderInTx,
  sumOpenFuturesOrderQuantity,
} from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

import { publishOrderChanged, publishUserNotification } from "../publish.js";
import type { FuturesMarkBook } from "../risk/futures-mark-book.js";
import type { MatcherDeps } from "./matcher-deps.js";
import type { OrderFailureTracker } from "./order-failures.js";
import type { PhaseTimeline } from "./phase-timeline.js";
import { isRetryableMatcherError } from "./retryable.js";

type TriggerContext = Omit<BaseOrderContext, "instrument"> & { readonly instrument: LoadedInstrument };

const HTTP_UNPROCESSABLE = 422;
const EMPTY_MARKS: ReadonlyMap<string, number> = new Map();

export interface ConditionalBarOutcome {
  readonly triggered: number;
  readonly rejected: number;
  readonly deferred: number;
  readonly cancelled: number;
}

type CandidateResult = "triggered" | "rejected" | "deferred" | "cancelled" | "skipped";

interface TriggerCommit {
  readonly result: "triggered" | "rejected" | "deferred" | "skipped";
  readonly userId: string | null;
  readonly notificationId: string | null;
  readonly order: { readonly id: string; readonly status: OrderStatus; readonly type: string } | null;
}

const SKIPPED: TriggerCommit = { result: "skipped", userId: null, notificationId: null, order: null };

/** Client order id of the order a conditional places; `orders UNIQUE (account_id, client_order_id)` is the second exactly-once guard. */
export function conditionalClientOrderId(conditionalId: string): string {
  return `${CONDITIONAL_CLIENT_ORDER_PREFIX}${conditionalId}`;
}

async function readSellableShares(trx: Transaction<DB>, input: { readonly accountId: string; readonly symbol: string }) {
  const row = await trx
    .selectFrom("positions")
    .select(["qty_available", "qty_pending"])
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .executeTakeFirst();
  return { available: row?.qty_available ?? 0, pending: row?.qty_pending ?? 0 };
}

async function loadTriggerContext(
  deps: MatcherDeps,
  input: { readonly symbol: string; readonly tradingDate: string },
): Promise<Omit<TriggerContext, "phase"> | null> {
  const instrument = await loadTradableInstrument(deps.db, input.symbol);
  if (instrument === undefined) {
    deps.log.warn({ symbol: input.symbol }, "conditional orders skipped: instrument missing");
    return null;
  }
  const rules = await deps.rules(input.tradingDate);
  const limits = await loadPriceLimits(deps.db, { instrument, tradingDate: input.tradingDate, rules });
  if (limits === null) {
    deps.log.warn({ symbol: input.symbol, tradingDate: input.tradingDate }, "conditional orders skipped: price limits unavailable");
    return null;
  }
  return { instrument, rules, limits };
}

function notificationPayload(
  row: ConditionalOrderRow,
  outcome: {
    readonly quantity: number;
    readonly priceScale: number;
    readonly orderId?: string;
    readonly rejectCode?: string;
    readonly rejectDetail?: string;
  },
) {
  return {
    conditionalOrderId: row.id,
    symbol: row.symbol,
    side: row.side,
    kind: row.kind,
    triggerPrice: row.trigger_price,
    priceScale: outcome.priceScale,
    orderType: row.order_type,
    limitPrice: row.limit_price,
    quantity: outcome.quantity,
    ...(outcome.orderId === undefined ? {} : { orderId: outcome.orderId }),
    ...(outcome.rejectCode === undefined ? {} : { rejectCode: outcome.rejectCode, rejectDetail: outcome.rejectDetail }),
  };
}

async function recordOutcome(
  trx: Transaction<DB>,
  input: {
    readonly row: ConditionalOrderRow;
    readonly placed: PlaceBaseOrderResult;
    readonly userId: string | null;
    readonly quantity: number;
    readonly priceScale: number;
    readonly barTs: Date;
    readonly now: Date;
  },
): Promise<TriggerCommit> {
  const { row, placed, userId, quantity, priceScale, barTs, now } = input;
  if (placed.ok) {
    await markConditionalTriggered(trx, { id: row.id, orderId: placed.order.id, barTs, now });
  } else {
    await markConditionalRejected(trx, { id: row.id, code: placed.code, detail: placed.detail, barTs, now });
  }
  if (row.oco_group_id !== null) {
    await cancelConditionalOrders(trx, { ocoGroupId: row.oco_group_id, reason: "oco_sibling", now });
  }
  const payload = placed.ok
    ? notificationPayload(row, { quantity, priceScale, orderId: placed.order.id })
    : notificationPayload(row, { quantity, priceScale, rejectCode: placed.code, rejectDetail: placed.detail });
  const notification =
    userId === null
      ? null
      : await insertNotification(trx, {
          userId,
          type: placed.ok ? "conditional_triggered" : "conditional_rejected",
          payload,
          dedupeKey: `cond:${row.id}`,
          createdAt: now,
        });
  return {
    result: placed.ok ? "triggered" : "rejected",
    userId,
    notificationId: notification?.id ?? null,
    order: placed.ok ? { id: placed.order.id, status: placed.order.status as OrderStatus, type: placed.order.type } : null,
  };
}

type TriggerAttempt =
  | { readonly kind: "deferred" }
  | { readonly kind: "placed"; readonly placed: PlaceBaseOrderResult; readonly quantity: number };

interface AttemptInput {
  readonly account: LockedAccount;
  readonly row: ConditionalOrderRow;
  readonly quantity: number;
  readonly context: TriggerContext;
  readonly tradingDate: string;
  readonly now: Date;
  readonly marks: ReadonlyMap<string, number>;
}

function draftFor(row: ConditionalOrderRow, quantity: number) {
  return {
    clientOrderId: conditionalClientOrderId(row.id),
    side: orderSideSchema.parse(row.side),
    type: conditionalOrderTypeSchema.parse(row.order_type),
    quantity,
    limitPrice: row.limit_price,
  };
}

async function attemptBaseTrigger(trx: Transaction<DB>, input: AttemptInput): Promise<TriggerAttempt> {
  const { account, row, quantity, context, tradingDate, now } = input;
  const shares = await readSellableShares(trx, { accountId: row.account_id, symbol: row.symbol });
  if (settlementGate({ quantity, ...shares }) === "defer") return { kind: "deferred" };
  const draft = draftFor(row, quantity);
  const placed = await placeBaseOrderInTx(trx, {
    account,
    draft,
    context,
    fingerprint: orderRequestFingerprint({ symbol: row.symbol, ...draft }),
    now,
    tradingDate,
    origin: "conditional",
  });
  return { kind: "placed", placed, quantity };
}

async function attemptFuturesTrigger(trx: Transaction<DB>, input: AttemptInput): Promise<TriggerAttempt> {
  const { account, row, quantity, context, tradingDate, now, marks } = input;
  const side = orderSideSchema.parse(row.side);
  const position = await lockFuturesPosition(trx, { accountId: row.account_id, symbol: row.symbol });
  const pendingCloseQuantity = await sumOpenFuturesOrderQuantity(trx, { accountId: row.account_id, symbol: row.symbol, side });
  const reduced = reduceOnlyQuantity({ quantity, side, netQuantity: position.netQuantity, pendingCloseQuantity });
  if (reduced === null) {
    return {
      kind: "placed",
      quantity,
      placed: {
        ok: false,
        status: HTTP_UNPROCESSABLE,
        code: "CONDITIONAL_POSITION_CLOSED",
        detail: `Position in ${row.symbol} is ${String(position.netQuantity)} contracts with ${String(pendingCloseQuantity)} already pending on the ${side} side; a ${side} conditional only reduces what is left of an open position.`,
      },
    };
  }
  const draft = draftFor(row, reduced);
  const placed = await placeFuturesOrderInTx(trx, {
    account,
    draft,
    context,
    fingerprint: orderRequestFingerprint({ symbol: row.symbol, ...draft }),
    now,
    tradingDate,
    marks,
    requestedSymbol: null,
    origin: "conditional",
  });
  return { kind: "placed", placed, quantity: reduced };
}

function accountKindRejection(account: LockedAccount, quantity: number): TriggerAttempt {
  return {
    kind: "placed",
    quantity,
    placed: {
      ok: false,
      status: HTTP_UNPROCESSABLE,
      code: "CONDITIONAL_ACCOUNT_KIND",
      detail: `Conditional orders run on base and derivatives accounts only; account ${account.id} is ${account.kind}.`,
    },
  };
}

const ATTEMPT_BY_KIND: Readonly<Record<string, (trx: Transaction<DB>, input: AttemptInput) => Promise<TriggerAttempt>>> = {
  base: attemptBaseTrigger,
  derivatives: attemptFuturesTrigger,
};

async function commitTrigger(
  deps: MatcherDeps,
  input: {
    readonly row: ConditionalOrderRow;
    readonly quantity: number;
    readonly bar: BarInput;
    readonly context: TriggerContext;
    readonly tradingDate: string;
    readonly marks: ReadonlyMap<string, number>;
  },
): Promise<TriggerCommit> {
  const { row, quantity, bar, context, tradingDate } = input;
  const barTs = new Date(bar.startMs);
  const now = deps.now();
  return deps.db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, row.account_id);
    // Guard 1 (BR-138): only an `active` row can be consumed; a reprocessed bar finds none.
    const claimed = await claimConditionalForTrigger(trx, row.id);
    if (claimed === undefined) return SKIPPED;
    const attemptFor = ATTEMPT_BY_KIND[account.kind];
    const attempt =
      attemptFor === undefined
        ? accountKindRejection(account, quantity)
        : await attemptFor(trx, { account, row, quantity, context, tradingDate, now, marks: input.marks });
    if (attempt.kind === "deferred") return { ...SKIPPED, result: "deferred" } as const;
    return recordOutcome(trx, {
      row,
      placed: attempt.placed,
      userId: account.userId,
      quantity: attempt.quantity,
      priceScale: context.instrument.priceScale,
      barTs,
      now,
    });
  });
}

async function publishTriggerCommit(deps: MatcherDeps, commit: TriggerCommit): Promise<void> {
  const { userId } = commit;
  const type: NotificationType = commit.result === "triggered" ? "conditional_triggered" : "conditional_rejected";
  await publishUserNotification({ redis: deps.redis, userId, notificationId: commit.notificationId, type, log: deps.log });
  if (commit.order === null) return;
  await publishOrderChanged({ redis: deps.redis, userId, orderId: commit.order.id, status: commit.order.status, log: deps.log });
  if (commit.order.type !== "MKT") return;
  // MKT fills through the existing immediate path (market-order.ts), exactly as an API-placed MKT order.
  const payload = JSON.stringify(tradeOrderEventSchema.parse({ v: 1, orderId: commit.order.id }));
  try {
    await deps.redis.publish(deps.channels.tradeOrders, payload);
  } catch (error) {
    deps.log.warn({ err: error, orderId: commit.order.id }, "failed to publish conditional MKT order; the startup scan fills it");
  }
}

async function cancelOrphan(deps: MatcherDeps, row: ConditionalOrderRow): Promise<boolean> {
  const count = await deps.db
    .transaction()
    .execute(async (trx) => cancelConditionalOrders(trx, { ids: [row.id], reason: "parent_unfilled", now: deps.now() }));
  return count > 0;
}

/** One candidate against one bar; `row` may be a stale snapshot (the claim re-checks it under lock). */
export async function triggerConditionalCandidate(
  deps: MatcherDeps,
  input: {
    readonly row: ConditionalOrderRow;
    readonly bar: BarInput;
    readonly context: TriggerContext;
    readonly tradingDate: string;
    readonly marks?: ReadonlyMap<string, number>;
  },
): Promise<CandidateResult> {
  const { row, bar } = input;
  const kind: ConditionalKind = conditionalKindSchema.parse(row.kind);
  const side = orderSideSchema.parse(row.side);
  if (!isConditionalTriggered({ kind, side, triggerPrice: row.trigger_price, bar })) return "skipped";
  const parent =
    row.parent_order_id === null
      ? null
      : await deps.db
          .selectFrom("orders")
          .select(["status", "filled_qty"])
          .where("id", "=", row.parent_order_id)
          .executeTakeFirstOrThrow();
  const quantity = conditionalTriggerQuantity({ quantity: row.qty, parentFilledQty: parent?.filled_qty ?? null });
  if (quantity === null) {
    const parentEnded = parent !== null && isEndedOrderStatus(parent.status);
    return parentEnded && (await cancelOrphan(deps, row)) ? "cancelled" : "skipped";
  }
  const commit = await commitTrigger(deps, { ...input, quantity, marks: input.marks ?? EMPTY_MARKS });
  if (commit.result === "triggered" || commit.result === "rejected") await publishTriggerCommit(deps, commit);
  return commit.result;
}

/**
 * Evaluates the active conditional orders of one symbol against a continuous-session 1m bar
 * (spec §3.4). The caller has already checked the bar's phase (`isContinuousBar`).
 */
export async function triggerConditionalsOnBar(
  deps: MatcherDeps,
  input: {
    readonly symbol: string;
    readonly bar: BarInput;
    readonly timeline: PhaseTimeline;
    readonly market: string;
    readonly failures: OrderFailureTracker;
    readonly marks: FuturesMarkBook;
  },
): Promise<ConditionalBarOutcome> {
  const counts = { triggered: 0, rejected: 0, deferred: 0, cancelled: 0 };
  const tradingDate = tradingDateOf(new Date(input.bar.startMs));
  const candidates = await listActiveConditionalsForBar(deps.db, {
    symbol: input.symbol,
    barStart: new Date(input.bar.startMs),
    tradingDate,
  });
  if (candidates.length === 0) return counts;
  const phase = input.timeline.phaseAt(input.market, input.bar.startMs);
  const base = await loadTriggerContext(deps, { symbol: input.symbol, tradingDate });
  if (phase === null || base === null) return counts;
  const context: TriggerContext = { ...base, phase };
  const marks = input.marks.marks();
  for (const row of candidates) {
    const failureKey = `cond:${row.id}`;
    if (input.failures.isQuarantined(failureKey)) continue;
    try {
      const result = await triggerConditionalCandidate(deps, { row, bar: input.bar, context, tradingDate, marks });
      if (result !== "skipped") counts[result] += 1;
    } catch (error) {
      if (isRetryableMatcherError(error)) throw error;
      input.failures.recordFailure({ orderId: failureKey, barStartMs: input.bar.startMs, error });
    }
  }
  return counts;
}
