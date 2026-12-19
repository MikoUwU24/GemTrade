import type { InternalJobName, InternalJobResult, InternationalMarket } from "@gemtrade/contracts";
import { publishNotification } from "@gemtrade/notification-store";
import {
  applyCorporateActions,
  applyInternationalCorporateActions,
  type InternationalCorporateActionRun,
  markFuturesToMarket,
  reconcileAllAccounts,
  settleDueSecurities,
  settleExpiredFutures,
  settleMaturedWarrants,
} from "@gemtrade/trading-store";

import type { MatcherDeps } from "../matcher/matcher-deps.js";
import { publishOrderChanged } from "../publish.js";
import { runCalendarReminders } from "./calendar-reminders.js";
import { runExpireConditionalOrders } from "./expire-conditional.js";
import { expireInactiveInstrumentOrders } from "./expire-instruments.js";
import { runPurgeDeletedUsers } from "./purge-deleted-users.js";
import { runScreenDiff } from "./screen-diff.js";

export type EodJob = (tradingDate: string) => Promise<InternalJobResult>;
export type EodJobRegistry = Readonly<Record<InternalJobName, EodJob>>;

const MAX_REPORTED_MISMATCHES = 50;

async function runSettleT2(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const result = await settleDueSecurities(deps.db, { tradingDate, now: deps.now(), market: "vn" });
  return {
    job: "settle-t2",
    tradingDate,
    status: "success",
    rows: result.journalsPosted,
    detail: { accountsChecked: result.accountsChecked, journalsPosted: result.journalsPosted },
  };
}

async function runCorporateActions(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const result = await applyCorporateActions(deps.db, { tradingDate, now: deps.now(), rules: deps.rules });
  return {
    job: "apply-corporate-actions",
    tradingDate,
    status: "success",
    rows: result.journalsPosted,
    detail: {
      actionsApplied: result.actionsApplied,
      actionsWaiting: result.actionsWaiting,
      journalsPosted: result.journalsPosted,
    },
  };
}

type InternationalCorporateJob = "apply-us-corporate-actions" | "apply-eu-corporate-actions" | "apply-tse-corporate-actions";

/** Markets of each international corporate-action job; each runs after its market's nightly Yahoo sync. */
const CORPORATE_JOB_MARKETS: Readonly<Record<InternationalCorporateJob, readonly InternationalMarket[]>> = {
  "apply-us-corporate-actions": ["us"],
  "apply-eu-corporate-actions": ["xetra", "lse", "paris"],
  "apply-tse-corporate-actions": ["tse"],
};

async function reportCorporateRun(
  deps: MatcherDeps,
  input: { readonly market: InternationalMarket; readonly tradingDate: string; readonly run: InternationalCorporateActionRun },
): Promise<void> {
  const { market, tradingDate, run } = input;
  for (const failure of run.actionsFailed) {
    deps.log.error({ ...failure, market, tradingDate }, "international corporate action failed and stays unapplied");
  }
  for (const shortfall of run.shortfalls) {
    deps.log.warn(
      { ...shortfall, market, tradingDate },
      shortfall.clawback === null
        ? "reverse split could not debit all shares and has no ex-date close to claw them back; load the close and settle by hand"
        : "reverse split could not debit all shares; clawed back their value at the ex-date close up to the market's wallet",
    );
  }
  for (const order of run.cancelledOrders) {
    await publishOrderChanged({ redis: deps.redis, userId: order.userId, orderId: order.orderId, status: "cancelled", log: deps.log });
  }
}

function sumRuns(runs: readonly InternationalCorporateActionRun[], pick: (run: InternationalCorporateActionRun) => number): number {
  return runs.reduce((sum, run) => sum + pick(run), 0);
}

/**
 * Splits and dividends of one job's markets for the session `tradingDate`, chained by Dagster after
 * that market's nightly Yahoo sync and before the international NAV (I1), independent of the VN preopen.
 */
async function runInternationalCorporateActions(
  deps: MatcherDeps,
  input: { readonly job: InternationalCorporateJob; readonly tradingDate: string },
): Promise<InternalJobResult> {
  const { job, tradingDate } = input;
  const runs: InternationalCorporateActionRun[] = [];
  for (const market of CORPORATE_JOB_MARKETS[job]) {
    const run = await applyInternationalCorporateActions(deps.db, { market, tradingDate, now: deps.now(), rules: deps.rules });
    await reportCorporateRun(deps, { market, tradingDate, run });
    runs.push(run);
  }
  const shortfalls = runs.flatMap((run) => run.shortfalls);
  const actionsFailed = sumRuns(runs, (run) => run.actionsFailed.length);
  const journalsPosted = sumRuns(runs, (run) => run.journalsPosted);
  return {
    job,
    tradingDate,
    status: actionsFailed > 0 ? "partial" : "success",
    rows: journalsPosted,
    detail: {
      actionsApplied: sumRuns(runs, (run) => run.actionsApplied),
      actionsWaiting: sumRuns(runs, (run) => run.actionsWaiting),
      actionsFailed,
      journalsPosted,
      ordersCancelled: sumRuns(runs, (run) => run.cancelledOrders.length),
      splitShortfalls: shortfalls.length,
      splitClawbackUncovered: shortfalls.reduce((sum, shortfall) => sum + (shortfall.clawback?.uncovered ?? 0), 0),
    },
  };
}

async function runExpireInstruments(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const now = deps.now();
  const warrants = await settleMaturedWarrants(deps.db, { tradingDate, now, rules: deps.rules });
  const futures = await settleExpiredFutures(deps.db, { tradingDate, now });
  for (const notification of futures.notifications) {
    try {
      await publishNotification(deps.redis, notification);
    } catch (error) {
      deps.log.warn(
        { err: error, notificationId: notification.id, userId: notification.userId },
        "failed to publish futures_settled notification",
      );
    }
  }
  const ordersExpired = await expireInactiveInstrumentOrders(deps);
  const missingPrices = [...warrants.missingPrices, ...futures.missingPrices];
  return {
    job: "expire-instruments",
    tradingDate,
    status: missingPrices.length > 0 ? "partial" : "success",
    rows: ordersExpired + warrants.journalsPosted + futures.accounts,
    detail: {
      ordersExpired,
      warrantsSettled: warrants.warrantsSettled,
      journalsPosted: warrants.journalsPosted,
      futuresContracts: [...futures.contracts],
      futuresAccounts: futures.accounts,
      missingPrices,
    },
  };
}

async function runMarkToMarket(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const result = await markFuturesToMarket(deps.db, { tradingDate, now: deps.now() });
  return {
    job: "mark-to-market",
    tradingDate,
    status: result.missingPrices.length > 0 ? "partial" : "success",
    rows: result.journals,
    detail: {
      accounts: result.accounts,
      journals: result.journals,
      missingPrices: [...result.missingPrices],
    },
  };
}

async function runReconcileLedger(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const result = await reconcileAllAccounts(deps.db);
  const mismatchCount = result.mismatches.length;
  return {
    job: "reconcile-ledger",
    tradingDate,
    status: mismatchCount > 0 ? "failed" : "success",
    rows: result.accountsChecked,
    detail: {
      accountsChecked: result.accountsChecked,
      mismatchCount,
      mismatches: result.mismatches.slice(0, MAX_REPORTED_MISMATCHES),
    },
  };
}

export function createEodJobs(deps: MatcherDeps): EodJobRegistry {
  return {
    ["settle-t2"]: (tradingDate) => runSettleT2(deps, tradingDate),
    ["apply-corporate-actions"]: (tradingDate) => runCorporateActions(deps, tradingDate),
    ["expire-instruments"]: (tradingDate) => runExpireInstruments(deps, tradingDate),
    ["mark-to-market"]: (tradingDate) => runMarkToMarket(deps, tradingDate),
    ["reconcile-ledger"]: (tradingDate) => runReconcileLedger(deps, tradingDate),
    ["screen-diff"]: (tradingDate) => runScreenDiff(deps, tradingDate),
    ["expire-conditional-orders"]: (tradingDate) => runExpireConditionalOrders(deps, tradingDate),
    ["calendar-reminders"]: (tradingDate) => runCalendarReminders(deps, tradingDate),
    ["apply-us-corporate-actions"]: (tradingDate) =>
      runInternationalCorporateActions(deps, { job: "apply-us-corporate-actions", tradingDate }),
    ["apply-eu-corporate-actions"]: (tradingDate) =>
      runInternationalCorporateActions(deps, { job: "apply-eu-corporate-actions", tradingDate }),
    ["apply-tse-corporate-actions"]: (tradingDate) =>
      runInternationalCorporateActions(deps, { job: "apply-tse-corporate-actions", tradingDate }),
    ["purge-deleted-users"]: (tradingDate) => runPurgeDeletedUsers(deps, tradingDate),
  };
}
