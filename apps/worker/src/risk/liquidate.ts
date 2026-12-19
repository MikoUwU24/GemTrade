import { randomUUID } from "node:crypto";

import type { SessionPhase } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { insertNotification } from "@gemtrade/notification-store";
import {
  assessMarginRisk,
  eligibleFromMs,
  type LiquidationStep,
  marginSnapshot,
  marginUtilizationBps,
  orderRequestFingerprint,
  planLiquidation,
  type RuleSet,
  tradingDateOf,
} from "@gemtrade/trading-core";
import {
  cancelOpenUserFuturesOrders,
  findOrderByClientId,
  freezeAccount,
  insertOrder,
  listOpenLiquidationSteps,
  loadPriceLimits,
  loadTradableInstrument,
  readFuturesAccountState,
} from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

export interface LiquidationTxInput {
  readonly accountId: string;
  readonly userId: string;
  readonly barTs: Date;
  readonly phase: SessionPhase;
  readonly rules: RuleSet;
  readonly marks: ReadonlyMap<string, number>;
}

export type LiquidationTxResult =
  | {
      readonly kind: "cancelled_only";
      readonly cancelledOrderIds: readonly string[];
    }
  | {
      readonly kind: "warn";
      readonly cancelledOrderIds: readonly string[];
      readonly utilizationBps: number | null;
      readonly netAsset: number;
      readonly marginInUse: number;
    }
  | {
      readonly kind: "liquidated";
      readonly cancelledOrderIds: readonly string[];
      readonly insertedOrderIds: readonly string[];
      readonly notificationId: string | null;
      readonly frozen: boolean;
    };

function liquidationClientOrderId(input: {
  readonly barTsMs: number;
  readonly symbol: string;
  readonly index: number;
  readonly totalSteps: number;
}): string {
  const base = `liq_${String(input.barTsMs)}_${input.symbol}`;
  return input.totalSteps === 1 ? base : `${base}_${String(input.index)}`;
}

async function loadLiquidationCeiling(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly symbol: string; readonly tradingDate: string; readonly rules: RuleSet },
): Promise<number> {
  const instrument = await loadTradableInstrument(trx, input.symbol);
  if (instrument === undefined) {
    throw new Error(`Liquidation instrument ${input.symbol} not found for account ${input.accountId}`);
  }
  const limits = await loadPriceLimits(trx, { instrument, tradingDate: input.tradingDate, rules: input.rules });
  if (limits === null) {
    throw new Error(
      `Price limits unavailable for liquidation of ${input.symbol} on ${input.tradingDate} (account ${input.accountId})`,
    );
  }
  return limits.ceil;
}

async function insertLiquidationStep(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly step: LiquidationStep;
    readonly clientOrderId: string;
    readonly barTs: Date;
    readonly tradingDate: string;
    readonly rules: RuleSet;
  },
): Promise<string | null> {
  const existing = await findOrderByClientId(trx, { accountId: input.accountId, clientOrderId: input.clientOrderId });
  if (existing !== undefined) return null;

  const ceiling = await loadLiquidationCeiling(trx, {
    accountId: input.accountId, symbol: input.step.symbol, tradingDate: input.tradingDate, rules: input.rules,
  });
  const orderId = randomUUID();
  await insertOrder(trx, {
    id: orderId,
    account_id: input.accountId,
    client_order_id: input.clientOrderId,
    symbol: input.step.symbol,
    requested_symbol: null,
    market: "DERIVATIVES",
    side: input.step.side,
    type: "MKT",
    qty: input.step.quantity,
    limit_price: null,
    hold_price: null,
    margin_price: ceiling,
    held_cash_remaining: 0,
    request_fingerprint: orderRequestFingerprint({
      symbol: input.step.symbol,
      side: input.step.side,
      type: "MKT",
      quantity: input.step.quantity,
      limitPrice: null,
    }),
    origin: "liquidation",
    placed_at: input.barTs,
    eligible_from: new Date(eligibleFromMs({ placedAtMs: input.barTs.getTime(), type: "MKT" })),
    trading_date: input.tradingDate,
  });
  return orderId;
}

async function placeLiquidationPlan(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly userId: string;
    readonly barTs: Date;
    readonly rules: RuleSet;
    readonly steps: readonly LiquidationStep[];
    readonly utilizationBps: number | null;
  },
): Promise<{ readonly insertedOrderIds: readonly string[]; readonly notificationId: string | null }> {
  const tradingDate = tradingDateOf(input.barTs);
  const barTsMs = input.barTs.getTime();
  const insertedOrderIds: string[] = [];
  const insertedSteps: LiquidationStep[] = [];

  for (let index = 0; index < input.steps.length; index++) {
    const step = input.steps[index]!;
    const clientOrderId = liquidationClientOrderId({
      barTsMs, symbol: step.symbol, index, totalSteps: input.steps.length,
    });
    const orderId = await insertLiquidationStep(trx, {
      accountId: input.accountId, step, clientOrderId, barTs: input.barTs, tradingDate, rules: input.rules,
    });
    if (orderId !== null) {
      insertedOrderIds.push(orderId);
      insertedSteps.push(step);
    }
  }
  if (insertedOrderIds.length === 0) return { insertedOrderIds, notificationId: null };

  const notification = await insertNotification(trx, {
    userId: input.userId,
    type: "margin_liquidation",
    payload: { accountId: input.accountId, utilizationBps: input.utilizationBps, steps: insertedSteps },
    createdAt: input.barTs,
    dedupeKey: `liq:${input.accountId}:${String(barTsMs)}`,
  });
  return { insertedOrderIds, notificationId: notification?.id ?? null };
}

/**
 * Cancels open user and conditional derivatives orders on an already-locked account, re-reads state,
 * plans and inserts forced-liquidation MKT orders (when `phase === "CONT"`), and freezes
 * insolvent accounts.
 */
export async function liquidateLockedAccount(
  trx: Transaction<DB>,
  input: LiquidationTxInput,
): Promise<LiquidationTxResult> {
  const cancelledOrderIds = await cancelOpenUserFuturesOrders(trx, {
    accountId: input.accountId,
    now: input.barTs,
  });
  const postState = await readFuturesAccountState(trx, { accountId: input.accountId, marks: input.marks });
  const postSnapshot = marginSnapshot({ account: postState, rules: input.rules.futures });
  const postLevel = assessMarginRisk({ snapshot: postSnapshot, rules: input.rules.futures });
  const postUtilizationBps = marginUtilizationBps(postSnapshot);

  if (postLevel === "ok") return { kind: "cancelled_only", cancelledOrderIds };
  if (postLevel === "warn" || (postLevel === "liquidate" && input.phase !== "CONT")) {
    return {
      kind: "warn",
      cancelledOrderIds,
      utilizationBps: postUtilizationBps,
      netAsset: postSnapshot.netAsset,
      marginInUse: postSnapshot.marginInUse,
    };
  }

  let insertedOrderIds: readonly string[] = [];
  let notificationId: string | null = null;
  if (input.phase === "CONT") {
    const pendingLiquidations = await listOpenLiquidationSteps(trx, input.accountId);
    const steps = planLiquidation({ account: postState, pendingLiquidations, rules: input.rules.futures });
    const placed = await placeLiquidationPlan(trx, {
      accountId: input.accountId,
      userId: input.userId,
      barTs: input.barTs,
      rules: input.rules,
      steps,
      utilizationBps: postUtilizationBps,
    });
    insertedOrderIds = placed.insertedOrderIds;
    notificationId = placed.notificationId;
  }

  const frozen = postLevel === "insolvent";
  if (frozen) await freezeAccount(trx, input.accountId);
  return { kind: "liquidated", cancelledOrderIds, insertedOrderIds, notificationId, frozen };
}
