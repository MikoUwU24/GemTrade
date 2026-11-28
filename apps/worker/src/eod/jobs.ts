import type { InternalJobName, InternalJobResult } from "@gemtrade/contracts";
import {
  applyCorporateActions,
  reconcileAllAccounts,
  settleDueSecurities,
  settleMaturedWarrants,
} from "@gemtrade/trading-store";

import type { MatcherDeps } from "../matcher/apply-bar-fill.js";
import { expireInactiveInstrumentOrders } from "./expire-instruments.js";

export type EodJob = (tradingDate: string) => Promise<InternalJobResult>;
export type EodJobRegistry = Readonly<Record<InternalJobName, EodJob>>;

const MAX_REPORTED_MISMATCHES = 50;

async function runSettleT2(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const result = await settleDueSecurities(deps.db, { tradingDate, now: deps.now() });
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

async function runExpireInstruments(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const ordersExpired = await expireInactiveInstrumentOrders(deps);
  const warrants = await settleMaturedWarrants(deps.db, { tradingDate, now: deps.now(), rules: deps.rules });
  return {
    job: "expire-instruments",
    tradingDate,
    status: warrants.missingPrices.length > 0 ? "partial" : "success",
    rows: ordersExpired + warrants.journalsPosted,
    detail: {
      ordersExpired,
      warrantsSettled: warrants.warrantsSettled,
      journalsPosted: warrants.journalsPosted,
      missingPrices: [...warrants.missingPrices],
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
    ["reconcile-ledger"]: (tradingDate) => runReconcileLedger(deps, tradingDate),
  };
}
