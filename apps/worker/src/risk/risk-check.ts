import { type NotificationType, type SessionPhase, sessionPhaseSchema } from "@gemtrade/contracts";
import { insertNotification, publishNotification } from "@gemtrade/notification-store";
import {
  assessMarginRisk,
  marginSnapshot,
  marginUtilizationBps,
  type RuleSet,
  tradingDateOf,
} from "@gemtrade/trading-core";
import {
  listAccountsWithPosition,
  lockAccount,
  readFuturesAccountState,
} from "@gemtrade/trading-store";
import type { Redis } from "ioredis";

import { fillMarketOrderNow } from "../matcher/market-order.js";
import type { MatcherDeps } from "../matcher/matcher-deps.js";
import { publishOrderChanged, type WorkerLogger } from "../publish.js";
import type { FuturesMarkBook } from "./futures-mark-book.js";
import { liquidateLockedAccount, type LiquidationTxResult } from "./liquidate.js";

const WARN_THROTTLE_SECONDS = 1800;

export interface RiskDeps extends MatcherDeps {
  readonly marks: FuturesMarkBook;
}

export interface RiskCheckOutcome {
  readonly checked: number;
  readonly warned: number;
  readonly liquidationOrders: number;
  readonly frozen: number;
}

type AccountEvalResult =
  | { readonly kind: "skip" }
  | { readonly kind: "ok" }
  | LiquidationTxResult;

export async function readDerivativesPhase(redis: Redis, log: WorkerLogger): Promise<SessionPhase> {
  const raw = await redis.hget("sys:state", "phase:DERIVATIVES");
  if (raw === null) {
    return "CLOSED";
  }
  try {
    const parsed = JSON.parse(raw) as { phase?: unknown };
    const result = sessionPhaseSchema.safeParse(parsed.phase);
    if (result.success) {
      return result.data;
    }
    log.warn({ raw }, "invalid phase:DERIVATIVES in sys:state; defaulting to CLOSED");
    return "CLOSED";
  } catch (error) {
    log.warn({ err: error, raw }, "malformed phase:DERIVATIVES JSON in sys:state; defaulting to CLOSED");
    return "CLOSED";
  }
}

async function safePublishNotification(
  deps: RiskDeps,
  input: { readonly userId: string; readonly id: string; readonly type: NotificationType },
): Promise<void> {
  try {
    await publishNotification(deps.redis, input);
  } catch (error) {
    deps.log.warn(
      { err: error, userId: input.userId, notificationId: input.id, type: input.type },
      "failed to publish risk notification",
    );
  }
}

async function emitThrottledWarning(
  deps: RiskDeps,
  input: {
    readonly accountId: string;
    readonly userId: string;
    readonly barTs: Date;
    readonly utilizationBps: number | null;
    readonly netAsset: number;
    readonly marginInUse: number;
  },
): Promise<boolean> {
  const acquired = await deps.redis.set(
    `risk:warn:${input.accountId}`,
    "1",
    "EX",
    WARN_THROTTLE_SECONDS,
    "NX",
  );
  if (acquired !== "OK") {
    return false;
  }

  const inserted = await deps.db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId: input.userId,
      type: "margin_warning",
      payload: {
        accountId: input.accountId,
        utilizationBps: input.utilizationBps,
        netAsset: input.netAsset,
        marginInUse: input.marginInUse,
      },
      createdAt: input.barTs,
    }),
  );

  if (inserted !== null) {
    await safePublishNotification(deps, {
      userId: input.userId,
      id: inserted.id,
      type: "margin_warning",
    });
  }
  return true;
}

async function evaluateAccountTx(
  deps: RiskDeps,
  input: {
    readonly accountId: string;
    readonly userId: string;
    readonly barTs: Date;
    readonly phase: SessionPhase;
    readonly rules: RuleSet;
    readonly marks: ReadonlyMap<string, number>;
  },
): Promise<AccountEvalResult> {
  return deps.db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, input.accountId);
    if (account.status !== "active") {
      return { kind: "skip" };
    }

    const state = await readFuturesAccountState(trx, {
      accountId: input.accountId,
      marks: input.marks,
    });
    const snapshot = marginSnapshot({ account: state, rules: input.rules.futures });
    const level = assessMarginRisk({ snapshot, rules: input.rules.futures });

    if (level === "ok") {
      return { kind: "ok" };
    }
    if (level === "warn" || (level === "liquidate" && input.phase !== "CONT")) {
      return {
        kind: "warn",
        cancelledOrderIds: [],
        utilizationBps: marginUtilizationBps(snapshot),
        netAsset: snapshot.netAsset,
        marginInUse: snapshot.marginInUse,
      };
    }

    return liquidateLockedAccount(trx, input);
  });
}

async function publishCancelledOrders(
  deps: RiskDeps,
  input: { readonly userId: string; readonly orderIds: readonly string[] },
): Promise<void> {
  for (const orderId of input.orderIds) {
    await publishOrderChanged({
      redis: deps.redis,
      userId: input.userId,
      orderId,
      status: "cancelled",
      log: deps.log,
    });
  }
}

async function applyPostCommitEffects(
  deps: RiskDeps,
  input: {
    readonly accountId: string;
    readonly userId: string;
    readonly barTs: Date;
    readonly result: AccountEvalResult;
  },
): Promise<{ readonly warned: number; readonly liquidationOrders: number; readonly frozen: number }> {
  const { result } = input;
  if (result.kind === "skip" || result.kind === "ok") {
    return { warned: 0, liquidationOrders: 0, frozen: 0 };
  }
  await publishCancelledOrders(deps, { userId: input.userId, orderIds: result.cancelledOrderIds });
  if (result.kind === "cancelled_only") return { warned: 0, liquidationOrders: 0, frozen: 0 };

  if (result.kind === "warn") {
    const sent = await emitThrottledWarning(deps, {
      accountId: input.accountId,
      userId: input.userId,
      barTs: input.barTs,
      utilizationBps: result.utilizationBps,
      netAsset: result.netAsset,
      marginInUse: result.marginInUse,
    });
    return { warned: sent ? 1 : 0, liquidationOrders: 0, frozen: 0 };
  }

  const barDeps: MatcherDeps = { ...deps, now: () => input.barTs };
  for (const orderId of result.insertedOrderIds) {
    await fillMarketOrderNow(barDeps, orderId);
  }
  if (result.notificationId !== null) {
    await safePublishNotification(deps, { userId: input.userId, id: result.notificationId, type: "margin_liquidation" });
  }
  return { warned: 0, liquidationOrders: result.insertedOrderIds.length, frozen: result.frozen ? 1 : 0 };
}

export async function runRiskCheck(
  deps: RiskDeps,
  input: { readonly symbol: string; readonly barTs: Date; readonly phase: SessionPhase },
): Promise<RiskCheckOutcome> {
  const tradingDate = tradingDateOf(input.barTs);
  const rules = await deps.rules(tradingDate);
  const marks = deps.marks.marks();
  const accounts = await listAccountsWithPosition(deps.db, input.symbol);

  let checked = 0;
  let warned = 0;
  let liquidationOrders = 0;
  let frozen = 0;

  for (const { accountId, userId } of accounts) {
    checked += 1;
    try {
      const result = await evaluateAccountTx(deps, {
        accountId,
        userId,
        barTs: input.barTs,
        phase: input.phase,
        rules,
        marks,
      });
      const delta = await applyPostCommitEffects(deps, {
        accountId,
        userId,
        barTs: input.barTs,
        result,
      });
      warned += delta.warned;
      liquidationOrders += delta.liquidationOrders;
      frozen += delta.frozen;
    } catch (error) {
      deps.log.error(
        { err: error, accountId, symbol: input.symbol, barTs: input.barTs.toISOString() },
        "margin risk check failed for account; continuing with remaining accounts",
      );
    }
  }

  return { checked, warned, liquidationOrders, frozen };
}
