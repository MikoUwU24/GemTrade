import type { Currency } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  averageCostAfterStockDividend,
  basePolicy,
  cashDividendAmount,
  cashDividendPostings,
  type RuleSet,
  stockDividendPostings,
  stockDividendShares,
} from "@gemtrade/trading-core";
import { type Kysely, type Selectable, sql } from "kysely";

import { lockAccount } from "./accounts.js";
import { loadSettlementDate } from "./calendar.js";
import { requireCashPerShare, requireRatio } from "./corporate-action-terms.js";
import { postJournal } from "./journal.js";

export interface CorporateActionRun {
  readonly actionsApplied: number;
  readonly actionsWaiting: number;
  readonly journalsPosted: number;
}

export type ActionRow = Selectable<DB["corporate_actions"]>;

export async function entitledHoldings(
  db: Kysely<DB>,
  input: {
    readonly symbol: string;
    readonly exDate: string;
    readonly accountKind?: "base" | "international";
  },
): Promise<readonly { readonly accountId: string; readonly quantity: number }[]> {
  const result = await sql<{ account_id: string; quantity: number }>`
    SELECT p.account_id, sum(p.amount)::bigint AS quantity
    FROM ledger_postings p
    JOIN ledger_journals j ON j.id = p.journal_id
    JOIN paper_accounts a ON a.id = p.account_id
    WHERE p.unit = ${input.symbol}
      AND p.bucket IN ('sec.available', 'sec.held', 'sec.pending')
      AND j.trading_date < ${input.exDate}::date
      AND a.kind = ${input.accountKind ?? "base"}
      AND a.status <> 'closed'
    GROUP BY p.account_id
    HAVING sum(p.amount) > 0
  `.execute(db);

  return result.rows.map((row) => ({
    accountId: row.account_id,
    quantity: Number(row.quantity),
  }));
}

export function isActionApplicable(action: ActionRow, primarySource: string): boolean {
  if (action.status === "confirmed" || action.status === "manual") {
    return true;
  }
  return action.status === "single_source" && action.source === primarySource;
}

async function isActionDue(
  db: Kysely<DB>,
  action: ActionRow,
  input: { readonly tradingDate: string; readonly ruleSet: RuleSet },
): Promise<boolean> {
  if (action.kind !== "cash_dividend") {
    return action.ex_date <= input.tradingDate;
  }
  const payDate =
    action.payment_date ??
    (await loadSettlementDate(db, {
      tradeDate: action.ex_date,
      days: input.ruleSet.corporate.cashPaymentFallbackDays,
    }));
  return payDate <= input.tradingDate;
}

export async function applyCashActionToAccount(
  db: Kysely<DB>,
  input: {
    readonly action: ActionRow;
    readonly holding: { readonly accountId: string; readonly quantity: number };
    readonly tradingDate: string;
    readonly now: Date;
    readonly cashUnit?: Currency;
  },
): Promise<boolean> {
  const { action, holding, tradingDate, now } = input;
  const cashUnit = input.cashUnit ?? basePolicy.cashUnit;
  const amount = cashDividendAmount({
    quantity: holding.quantity,
    cashPerShare: requireCashPerShare(action),
    cashPerShareScale: action.cash_per_share_scale,
  });
  const postings = cashDividendPostings({ accountId: holding.accountId, amount, cashUnit });
  if (postings.length === 0) return false;

  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, holding.accountId);
    return postJournal(trx, {
      accountId: holding.accountId,
      kind: "corporate_action",
      refType: "corporate_action",
      refId: String(action.id),
      tradingDate,
      occurredAt: now,
      idempotencyKey: `ca:${String(action.id)}:${holding.accountId}`,
      postings,
    });
  });
}

async function applyStockActionToAccount(
  db: Kysely<DB>,
  input: {
    readonly action: ActionRow;
    readonly holding: { readonly accountId: string; readonly quantity: number };
    readonly tradingDate: string;
    readonly now: Date;
    readonly availableOn: string;
  },
): Promise<boolean> {
  const { action, holding, tradingDate, now, availableOn } = input;
  const ratio = requireRatio(action);
  const newShares = stockDividendShares({
    quantity: holding.quantity,
    ratioNumerator: ratio.numerator,
    ratioDenominator: ratio.denominator,
  });
  const postings = stockDividendPostings({ accountId: holding.accountId, symbol: action.symbol, shares: newShares, availableOn });
  if (postings.length === 0) return false;

  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, holding.accountId);
    const posRow = await trx
      .selectFrom("positions")
      .select(["qty_available", "qty_held", "qty_pending", "avg_cost"])
      .where("account_id", "=", holding.accountId)
      .where("symbol", "=", action.symbol)
      .executeTakeFirst();

    const posted = await postJournal(trx, {
      accountId: holding.accountId,
      kind: "corporate_action",
      refType: "corporate_action",
      refId: String(action.id),
      tradingDate,
      occurredAt: now,
      idempotencyKey: `ca:${String(action.id)}:${holding.accountId}`,
      postings,
    });

    if (posted && posRow !== undefined) {
      const currentTotal = posRow.qty_available + posRow.qty_held + posRow.qty_pending;
      const nextAvg = averageCostAfterStockDividend({ quantity: currentTotal, averageCost: posRow.avg_cost, newShares });
      await trx
        .updateTable("positions")
        .set({ avg_cost: nextAvg, updated_at: sql`now()` })
        .where("account_id", "=", holding.accountId)
        .where("symbol", "=", action.symbol)
        .execute();
    }
    return posted;
  });
}

async function applySingleAction(
  db: Kysely<DB>,
  action: ActionRow,
  input: { readonly tradingDate: string; readonly now: Date; readonly ruleSet: RuleSet },
): Promise<number> {
  const holdings = await entitledHoldings(db, { symbol: action.symbol, exDate: action.ex_date });
  const availableOn =
    action.kind === "cash_dividend"
      ? ""
      : await loadSettlementDate(db, {
          tradeDate: action.ex_date,
          days: input.ruleSet.corporate.stockDividendLockDays,
        });

  let journalsPosted = 0;
  for (const holding of holdings) {
    const posted =
      action.kind === "cash_dividend"
        ? await applyCashActionToAccount(db, { action, holding, tradingDate: input.tradingDate, now: input.now })
        : await applyStockActionToAccount(db, {
            action,
            holding,
            tradingDate: input.tradingDate,
            now: input.now,
            availableOn,
          });
    if (posted) journalsPosted += 1;
  }

  await db
    .updateTable("corporate_actions")
    .set({ applied_at: input.now })
    .where("id", "=", action.id)
    .execute();
  return journalsPosted;
}

export async function applyCorporateActions(
  db: Kysely<DB>,
  input: {
    readonly tradingDate: string;
    readonly now: Date;
    readonly rules: (tradingDate: string) => Promise<RuleSet>;
  },
): Promise<CorporateActionRun> {
  const unapplied = await db
    .selectFrom("corporate_actions")
    .innerJoin("instruments", "instruments.symbol", "corporate_actions.symbol")
    .selectAll("corporate_actions")
    .where("instruments.market", "=", "vn")
    .where("applied_at", "is", null)
    .orderBy("ex_date", "asc")
    .orderBy("id", "asc")
    .execute();

  let actionsApplied = 0;
  let actionsWaiting = 0;
  let journalsPosted = 0;

  for (const action of unapplied) {
    const ruleSet = await input.rules(action.ex_date);
    if (!isActionApplicable(action, ruleSet.corporate.primarySource)) {
      actionsWaiting += 1;
      continue;
    }
    const due = await isActionDue(db, action, { tradingDate: input.tradingDate, ruleSet });
    if (!due) {
      actionsWaiting += 1;
      continue;
    }
    journalsPosted += await applySingleAction(db, action, {
      tradingDate: input.tradingDate,
      now: input.now,
      ruleSet,
    });
    actionsApplied += 1;
  }

  return { actionsApplied, actionsWaiting, journalsPosted };
}
