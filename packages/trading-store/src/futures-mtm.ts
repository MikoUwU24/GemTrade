import type { FuturesRuleParams } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  isBalanced,
  marginSnapshot,
  markToMarket,
  markToMarketPostings,
  vndPerPriceUnit,
} from "@gemtrade/trading-core";
import { type Kysely, sql, type Transaction } from "kysely";

import { lockAccount } from "./accounts.js";
import {
  freezeAccount,
  lockFuturesPosition,
  readFuturesAccountState,
  saveFuturesPositionPrices,
} from "./futures.js";
import { UnbalancedJournalError } from "./journal.js";
import { loadRuleSet } from "./rules.js";

const ZERO_ROWS = 0n;

interface OpenPositionCandidate {
  readonly accountId: string;
  readonly symbol: string;
  readonly vndPerPriceUnit: number;
}

async function listOpenFuturesPositions(db: Kysely<DB>): Promise<OpenPositionCandidate[]> {
  const rows = await db
    .selectFrom("futures_positions")
    .innerJoin("paper_accounts", "paper_accounts.id", "futures_positions.account_id")
    .innerJoin("instruments", "instruments.symbol", "futures_positions.symbol")
    .innerJoin("future_details", "future_details.symbol", "futures_positions.symbol")
    .select([
      "futures_positions.account_id",
      "futures_positions.symbol",
      "instruments.price_scale",
      "future_details.multiplier",
    ])
    .where("futures_positions.net_qty", "<>", 0)
    .where("paper_accounts.kind", "=", "derivatives")
    .where("paper_accounts.status", "<>", "closed")
    .orderBy("futures_positions.account_id", "asc")
    .orderBy("futures_positions.symbol", "asc")
    .execute();

  return rows.map((row) => ({
    accountId: row.account_id,
    symbol: row.symbol,
    vndPerPriceUnit: vndPerPriceUnit({ multiplier: row.multiplier, priceScale: row.price_scale }),
  }));
}

async function loadSettleCloses(
  db: Kysely<DB>,
  input: { readonly symbols: readonly string[]; readonly tradingDate: string },
): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom("ohlcv_1d")
    .select(["symbol", "close"])
    .where("symbol", "in", [...input.symbols])
    .where("date", "=", input.tradingDate)
    .execute();

  const closes = new Map<string, number>();
  for (const row of rows) {
    closes.set(row.symbol, row.close);
  }
  return closes;
}

async function applyFuturesCashDelta(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly delta: number },
): Promise<void> {
  const updated = await trx
    .updateTable("futures_balances")
    .set({
      cash: sql`futures_balances.cash + ${input.delta}`,
      updated_at: sql`now()`,
    })
    .where("account_id", "=", input.accountId)
    .executeTakeFirst();

  if (updated.numUpdatedRows === ZERO_ROWS) {
    await trx
      .insertInto("futures_balances")
      .values({ account_id: input.accountId, cash: input.delta })
      .execute();
  }
}

async function insertMtmJournal(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly tradingDate: string;
    readonly now: Date;
    readonly idempotencyKey: string;
  },
): Promise<{ readonly id: number } | undefined> {
  return trx
    .insertInto("ledger_journals")
    .values({
      account_id: input.accountId,
      kind: "futures_mtm",
      ref_type: "instrument",
      ref_id: input.symbol,
      trading_date: input.tradingDate,
      occurred_at: input.now,
      idempotency_key: input.idempotencyKey,
    })
    .onConflict((oc) => oc.column("idempotency_key").doNothing())
    .returning("id")
    .executeTakeFirst();
}

async function insertMtmPostings(
  trx: Transaction<DB>,
  input: {
    readonly journalId: number;
    readonly accountId: string;
    readonly pnl: number;
    readonly postings: ReturnType<typeof markToMarketPostings>;
  },
): Promise<void> {
  if (input.postings.length === 0) {
    return;
  }
  await trx
    .insertInto("ledger_postings")
    .values(
      input.postings.map((posting) => ({
        journal_id: input.journalId,
        account_id: posting.accountId,
        bucket: posting.bucket,
        unit: posting.unit,
        amount: posting.amount,
        available_on: posting.availableOn,
      })),
    )
    .execute();
  await applyFuturesCashDelta(trx, { accountId: input.accountId, delta: input.pnl });
}

async function markContractInTx(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly settlePrice: number;
    readonly vndPerPriceUnit: number;
    readonly tradingDate: string;
    readonly now: Date;
  },
): Promise<boolean> {
  await lockAccount(trx, input.accountId);
  const position = await lockFuturesPosition(trx, {
    accountId: input.accountId,
    symbol: input.symbol,
  });
  if (position.netQuantity === 0) {
    return false;
  }

  const { pnl, next } = markToMarket({
    position,
    settlePrice: input.settlePrice,
    vndPerPriceUnit: input.vndPerPriceUnit,
  });
  const postings = markToMarketPostings({ accountId: input.accountId, symbol: input.symbol, pnl });
  const idempotencyKey = `mtm:${input.tradingDate}:${input.symbol}:${input.accountId}`;
  if (postings.length > 0 && !isBalanced(postings)) {
    throw new UnbalancedJournalError(idempotencyKey);
  }

  const inserted = await insertMtmJournal(trx, {
    accountId: input.accountId,
    symbol: input.symbol,
    tradingDate: input.tradingDate,
    now: input.now,
    idempotencyKey,
  });
  if (inserted === undefined) {
    return false;
  }

  await insertMtmPostings(trx, { journalId: inserted.id, accountId: input.accountId, pnl, postings });
  await saveFuturesPositionPrices(trx, { accountId: input.accountId, symbol: input.symbol, position: next });
  return true;
}

async function markContractForAccount(
  db: Kysely<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly settlePrice: number;
    readonly vndPerPriceUnit: number;
    readonly tradingDate: string;
    readonly now: Date;
  },
): Promise<boolean> {
  return db.transaction().execute((trx) => markContractInTx(trx, input));
}

async function freezeIfInsolvent(
  db: Kysely<DB>,
  input: {
    readonly accountId: string;
    readonly settlePrices: ReadonlyMap<string, number>;
    readonly rules: FuturesRuleParams;
  },
): Promise<void> {
  const preState = await readFuturesAccountState(db, {
    accountId: input.accountId,
    marks: input.settlePrices,
  });
  if (marginSnapshot({ account: preState, rules: input.rules }).netAsset > 0) {
    return;
  }
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    const state = await readFuturesAccountState(trx, {
      accountId: input.accountId,
      marks: input.settlePrices,
    });
    if (marginSnapshot({ account: state, rules: input.rules }).netAsset <= 0) {
      await freezeAccount(trx, input.accountId);
    }
  });
}

function groupByAccount(
  candidates: readonly OpenPositionCandidate[],
  settlePrices: ReadonlyMap<string, number>,
): Map<string, OpenPositionCandidate[]> {
  const byAccount = new Map<string, OpenPositionCandidate[]>();
  for (const candidate of candidates) {
    if (!settlePrices.has(candidate.symbol)) {
      continue;
    }
    const list = byAccount.get(candidate.accountId);
    if (list === undefined) {
      byAccount.set(candidate.accountId, [candidate]);
    } else {
      list.push(candidate);
    }
  }
  return byAccount;
}

export async function markFuturesToMarket(
  db: Kysely<DB>,
  input: { readonly tradingDate: string; readonly now: Date },
): Promise<{ accounts: number; journals: number; missingPrices: string[] }> {
  const candidates = await listOpenFuturesPositions(db);
  if (candidates.length === 0) {
    return { accounts: 0, journals: 0, missingPrices: [] };
  }

  const symbols = [...new Set(candidates.map((candidate) => candidate.symbol))].sort();
  const settlePrices = await loadSettleCloses(db, { symbols, tradingDate: input.tradingDate });
  const missingPrices = symbols.filter((symbol) => !settlePrices.has(symbol));
  const byAccount = groupByAccount(candidates, settlePrices);
  if (byAccount.size === 0) {
    return { accounts: 0, journals: 0, missingPrices };
  }

  const ruleSet = await loadRuleSet(db, input.tradingDate);
  let journals = 0;
  for (const [accountId, positions] of byAccount) {
    for (const pos of positions) {
      const posted = await markContractForAccount(db, {
        accountId,
        symbol: pos.symbol,
        settlePrice: settlePrices.get(pos.symbol)!,
        vndPerPriceUnit: pos.vndPerPriceUnit,
        tradingDate: input.tradingDate,
        now: input.now,
      });
      if (posted) {
        journals += 1;
      }
    }
    await freezeIfInsolvent(db, {
      accountId,
      settlePrices,
      rules: ruleSet.futures,
    });
  }

  return { accounts: byAccount.size, journals, missingPrices };
}
