import type { DB } from "@gemtrade/db";
import { insertNotification, type PublishNotificationInput } from "@gemtrade/notification-store";
import {
  finalSettlementPnl,
  markToMarketPostings,
  type PostingDraft,
  SYSTEM_ACCOUNT_ID,
} from "@gemtrade/trading-core";
import type { Kysely, Transaction } from "kysely";

import { lockAccount } from "./accounts.js";
import { lockFuturesPosition, saveFuturesPositionPrices } from "./futures.js";
import { postJournal } from "./journal.js";
import { closeOrder } from "./lifecycle.js";
import { lockAccountOrder } from "./orders.js";

const OPEN_ORDER_STATUSES = ["open", "partially_filled"] as const;

export interface FuturesExpiryRun {
  readonly contracts: readonly string[];
  readonly accounts: number;
  readonly missingPrices: readonly string[];
  readonly notifications: readonly PublishNotificationInput[];
}

interface ExpiredFutureRow {
  readonly symbol: string;
  readonly underlyingIndex: string;
  readonly lastTradingDate: string;
  readonly multiplier: number;
  readonly priceScale: number;
  readonly indexPriceScale: number;
}

interface ContractHolder {
  readonly accountId: string;
  readonly userId: string | null;
}

interface AccountSettlementResult {
  readonly settled: boolean;
  readonly notification: PublishNotificationInput | null;
}

async function listExpiredUnsettledFutures(
  db: Kysely<DB>,
  tradingDate: string,
): Promise<ExpiredFutureRow[]> {
  const rows = await db
    .selectFrom("future_details")
    .innerJoin("instruments as contract", "contract.symbol", "future_details.symbol")
    .innerJoin("instruments as underlying", "underlying.symbol", "future_details.underlying_index")
    .leftJoin("instrument_settlements", "instrument_settlements.symbol", "contract.symbol")
    .select([
      "future_details.symbol",
      "future_details.underlying_index",
      "future_details.last_trading_date",
      "future_details.multiplier",
      "contract.price_scale as contract_price_scale",
      "underlying.price_scale as index_price_scale",
    ])
    .where("future_details.last_trading_date", "<", tradingDate)
    .where("instrument_settlements.symbol", "is", null)
    .where((eb) =>
      eb.or([
        eb("contract.status", "<>", "expired"),
        eb.exists(
          eb
            .selectFrom("futures_positions as fp")
            .innerJoin("paper_accounts as pa", "pa.id", "fp.account_id")
            .select("fp.account_id")
            .whereRef("fp.symbol", "=", "contract.symbol")
            .where("fp.net_qty", "<>", 0)
            .where("pa.status", "in", ["active", "frozen"]),
        ),
      ]),
    )
    .orderBy("future_details.symbol", "asc")
    .execute();

  return rows.map((row) => ({
    symbol: row.symbol,
    underlyingIndex: row.underlying_index,
    lastTradingDate: row.last_trading_date,
    multiplier: row.multiplier,
    priceScale: row.contract_price_scale,
    indexPriceScale: row.index_price_scale,
  }));
}

async function loadUnderlyingClose(
  db: Kysely<DB>,
  input: { readonly underlyingIndex: string; readonly lastTradingDate: string },
): Promise<number | null> {
  const row = await db
    .selectFrom("ohlcv_1d")
    .select("close")
    .where("symbol", "=", input.underlyingIndex)
    .where("date", "=", input.lastTradingDate)
    .executeTakeFirst();

  return row?.close ?? null;
}

async function listContractHolderAccounts(
  db: Kysely<DB>,
  symbol: string,
): Promise<ContractHolder[]> {
  const rows = await db
    .selectFrom("futures_positions")
    .innerJoin("paper_accounts", "paper_accounts.id", "futures_positions.account_id")
    .select(["futures_positions.account_id", "paper_accounts.user_id"])
    .where("futures_positions.symbol", "=", symbol)
    .where("futures_positions.net_qty", "<>", 0)
    .where("paper_accounts.kind", "=", "derivatives")
    .where("paper_accounts.status", "<>", "closed")
    .orderBy("futures_positions.account_id", "asc")
    .execute();

  return rows.map((row) => ({
    accountId: row.account_id,
    userId: row.user_id,
  }));
}

async function expireOpenOrdersOn(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly symbol: string; readonly now: Date },
): Promise<void> {
  const openRows = await trx
    .selectFrom("orders")
    .select("id")
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .where("status", "in", [...OPEN_ORDER_STATUSES])
    .execute();

  for (const openRow of openRows) {
    const order = await lockAccountOrder(trx, { accountId: input.accountId, orderId: openRow.id });
    if (
      order !== undefined &&
      OPEN_ORDER_STATUSES.includes(order.status as (typeof OPEN_ORDER_STATUSES)[number])
    ) {
      await closeOrder(trx, { order, status: "expired", now: input.now });
    }
  }
}

function buildSettlementPostings(input: {
  readonly accountId: string;
  readonly symbol: string;
  readonly netQuantity: number;
  readonly pnl: number;
}): readonly PostingDraft[] {
  return [
    {
      accountId: input.accountId,
      bucket: "fut.position",
      unit: input.symbol,
      amount: -input.netQuantity,
      availableOn: null,
    },
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.market",
      unit: input.symbol,
      amount: input.netQuantity,
      availableOn: null,
    },
    ...markToMarketPostings({
      accountId: input.accountId,
      symbol: input.symbol,
      pnl: input.pnl,
    }),
  ];
}

async function insertSettledNotification(
  trx: Transaction<DB>,
  input: {
    readonly userId: string | null;
    readonly accountId: string;
    readonly symbol: string;
    readonly finalPrice: number;
    readonly pnl: number;
    readonly now: Date;
    readonly dedupeKey: string;
  },
): Promise<PublishNotificationInput | null> {
  if (input.userId === null) {
    return null;
  }
  const inserted = await insertNotification(trx, {
    userId: input.userId,
    type: "futures_settled",
    payload: {
      accountId: input.accountId,
      symbol: input.symbol,
      finalPrice: input.finalPrice,
      pnl: input.pnl,
    },
    createdAt: input.now,
    dedupeKey: input.dedupeKey,
  });
  return inserted === null
    ? null
    : { userId: input.userId, id: inserted.id, type: "futures_settled" };
}

interface SettleFutureTxInput {
  readonly contract: ExpiredFutureRow;
  readonly holder: ContractHolder;
  readonly finalPrice: number;
  readonly tradingDate: string;
  readonly now: Date;
}

async function settleFutureInTx(
  trx: Transaction<DB>,
  input: SettleFutureTxInput,
): Promise<AccountSettlementResult> {
  const { contract, holder, finalPrice, tradingDate, now } = input;
  await lockAccount(trx, holder.accountId);
  await expireOpenOrdersOn(trx, { accountId: holder.accountId, symbol: contract.symbol, now });
  const position = await lockFuturesPosition(trx, { accountId: holder.accountId, symbol: contract.symbol });
  if (position.netQuantity === 0) return { settled: false, notification: null };

  const pnl = finalSettlementPnl({
    position,
    indexClose: finalPrice,
    indexPriceScale: contract.indexPriceScale,
    contract: { priceScale: contract.priceScale, multiplier: contract.multiplier },
  });
  const idempotencyKey = `futx:${contract.symbol}:${holder.accountId}`;
  const postings = buildSettlementPostings({
    accountId: holder.accountId,
    symbol: contract.symbol,
    netQuantity: position.netQuantity,
    pnl,
  });
  const posted = await postJournal(trx, {
    accountId: holder.accountId,
    kind: "futures_settlement",
    refType: "instrument",
    refId: contract.symbol,
    tradingDate,
    occurredAt: now,
    idempotencyKey,
    postings,
  });
  if (!posted) return { settled: false, notification: null };

  await saveFuturesPositionPrices(trx, {
    accountId: holder.accountId,
    symbol: contract.symbol,
    position: { netQuantity: 0, avgPrice: 0, lastSettlePrice: null },
  });
  const notification = await insertSettledNotification(trx, {
    userId: holder.userId,
    accountId: holder.accountId,
    symbol: contract.symbol,
    finalPrice,
    pnl,
    now,
    dedupeKey: idempotencyKey,
  });
  return { settled: true, notification };
}

async function recordContractExpired(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly tradingDate: string; readonly finalPrice: number },
): Promise<void> {
  await db
    .insertInto("instrument_settlements")
    .values({
      symbol: input.symbol,
      settled_on: input.tradingDate,
      settlement_price: input.finalPrice,
      closes_source: "ohlcv_1d",
    })
    .onConflict((oc) => oc.column("symbol").doNothing())
    .execute();

  await db
    .updateTable("instruments")
    .set({ status: "expired" })
    .where("symbol", "=", input.symbol)
    .execute();
}

async function settleSingleFuture(
  db: Kysely<DB>,
  contract: ExpiredFutureRow,
  input: { readonly tradingDate: string; readonly now: Date },
): Promise<{
  readonly settled: boolean;
  readonly accounts: number;
  readonly notifications: readonly PublishNotificationInput[];
}> {
  // Anchored on last_trading_date, not the run date: late or retried runs settle at the same index close.
  const finalPrice = await loadUnderlyingClose(db, {
    underlyingIndex: contract.underlyingIndex,
    lastTradingDate: contract.lastTradingDate,
  });
  if (finalPrice === null) {
    return { settled: false, accounts: 0, notifications: [] };
  }

  const holders = await listContractHolderAccounts(db, contract.symbol);
  let accounts = 0;
  const notifications: PublishNotificationInput[] = [];

  for (const holder of holders) {
    const result = await db.transaction().execute((trx) =>
      settleFutureInTx(trx, {
        contract,
        holder,
        finalPrice,
        tradingDate: input.tradingDate,
        now: input.now,
      }),
    );
    if (result.settled) accounts += 1;
    if (result.notification !== null) notifications.push(result.notification);
  }

  await recordContractExpired(db, {
    symbol: contract.symbol,
    tradingDate: input.tradingDate,
    finalPrice,
  });
  return { settled: true, accounts, notifications };
}

export async function settleExpiredFutures(
  db: Kysely<DB>,
  input: { readonly tradingDate: string; readonly now: Date },
): Promise<FuturesExpiryRun> {
  const futures = await listExpiredUnsettledFutures(db, input.tradingDate);
  if (futures.length === 0) {
    return { contracts: [], accounts: 0, missingPrices: [], notifications: [] };
  }

  const contracts: string[] = [];
  const missingPrices: string[] = [];
  const notifications: PublishNotificationInput[] = [];
  let accounts = 0;

  for (const contract of futures) {
    const result = await settleSingleFuture(db, contract, input);
    if (!result.settled) {
      missingPrices.push(contract.symbol);
    } else {
      contracts.push(contract.symbol);
      accounts += result.accounts;
      notifications.push(...result.notifications);
    }
  }

  return { contracts, accounts, missingPrices, notifications };
}
