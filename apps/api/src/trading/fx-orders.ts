import {
  type FxOrder,
  type FxOrderCreate,
  type FxRatesResponse,
  MARKET_TIME_ZONE,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type FxRates, tradingDateOf } from "@gemtrade/trading-core";
import {
  AccountLockTimeout,
  findActiveInternationalAccount,
  findFxOrderByClientId,
  findOwnedFxOrderAccount,
  fxHoldIdempotencyKey,
  fxHoldPostings,
  type FxOrderRow,
  insertFxOrder,
  listAccountFxOrders,
  lockAccount,
  lockAccountFxOrder,
  postJournal,
  readWalletAvailable,
  releaseFxOrderInTx,
  toFxOrderDto,
} from "@gemtrade/trading-store";
import { type Kysely, sql, type Transaction } from "kysely";

import { ProblemError } from "../problem.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;

export interface FxOrdersDeps {
  readonly db: Kysely<DB>;
  readonly marketClock: () => Date;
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

function assertSameReplayPayload(existing: FxOrderRow, body: FxOrderCreate): void {
  const matches =
    existing.from_currency === body.from &&
    existing.to_currency === body.to &&
    existing.amount_from === body.amount;
  if (!matches) {
    throw new ProblemError(
      HTTP_CONFLICT,
      "ORDER_IDEMPOTENCY_KEY_REUSED",
      `clientOrderId ${body.clientOrderId} was already used for a different FX order; send a new clientOrderId.`,
    );
  }
}

async function placeFxOrderInTx(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly body: FxOrderCreate; readonly now: Date },
): Promise<{ readonly order: FxOrder; readonly created: boolean }> {
  const { accountId, body, now } = input;
  const account = await lockAccountOrThrow(trx, accountId);
  if (account.status !== "active") {
    throw new ProblemError(
      HTTP_CONFLICT,
      "ACCOUNT_STATUS_INACTIVE",
      `Account ${account.id} is ${account.status} and cannot place FX orders.`,
    );
  }

  const existing = await findFxOrderByClientId(trx, { accountId, clientOrderId: body.clientOrderId });
  if (existing !== undefined) {
    assertSameReplayPayload(existing, body);
    return { order: toFxOrderDto(existing), created: false };
  }

  const available = await readWalletAvailable(trx, { accountId, currency: body.from });
  if (available < body.amount) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "FX_CASH_INSUFFICIENT",
      `Insufficient ${body.from} balance: available ${String(available)}, requested ${String(body.amount)}.`,
    );
  }

  const inserted = await insertFxOrder(trx, {
    accountId,
    clientOrderId: body.clientOrderId,
    from: body.from,
    to: body.to,
    amount: body.amount,
    placedAt: now,
  });

  await postJournal(trx, {
    accountId,
    kind: "fx_hold",
    refType: "fx_order",
    refId: inserted.id,
    tradingDate: tradingDateOf(now, MARKET_TIME_ZONE.us),
    occurredAt: now,
    idempotencyKey: fxHoldIdempotencyKey(inserted.id),
    postings: fxHoldPostings({ accountId, currency: body.from, amount: body.amount }),
  });

  return { order: toFxOrderDto(inserted), created: true };
}

export async function placeFxOrder(
  deps: FxOrdersDeps,
  request: { readonly userId: string; readonly body: FxOrderCreate },
): Promise<{ readonly order: FxOrder; readonly created: boolean }> {
  if (request.body.from === request.body.to) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "FX_SAME_CURRENCY",
      `Source and destination currencies must differ (got ${request.body.from}).`,
    );
  }
  const account = await findActiveInternationalAccount(deps.db, request.userId);
  if (account === undefined) {
    throw new ProblemError(
      HTTP_NOT_FOUND,
      "NOT_FOUND",
      "No active international account found for this user. Open an international account first.",
    );
  }
  const now = deps.marketClock();
  return deps.db.transaction().execute((trx) =>
    placeFxOrderInTx(trx, { accountId: account.id, body: request.body, now }),
  );
}

export async function cancelFxOrder(
  deps: FxOrdersDeps,
  request: { readonly userId: string; readonly orderId: string },
): Promise<FxOrder> {
  const owned = await findOwnedFxOrderAccount(deps.db, {
    userId: request.userId,
    orderId: request.orderId,
  });
  if (owned === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "FX_ORDER_NOT_FOUND", `FX order ${request.orderId} not found.`);
  }

  const now = deps.marketClock();
  return deps.db.transaction().execute(async (trx) => {
    // Lock paper_accounts before fx_orders to match resetAccount and avoid AB-BA deadlocks.
    await lockAccountOrThrow(trx, owned.accountId);
    const order = await lockAccountFxOrder(trx, { accountId: owned.accountId, orderId: owned.id });
    if (order === undefined) {
      throw new ProblemError(HTTP_NOT_FOUND, "FX_ORDER_NOT_FOUND", `FX order ${request.orderId} not found.`);
    }
    if (order.status !== "pending") {
      throw new ProblemError(
        HTTP_CONFLICT,
        "FX_ORDER_NOT_PENDING",
        `FX order ${order.id} has status "${order.status}" and cannot be cancelled.`,
      );
    }
    const cancelled = await releaseFxOrderInTx(trx, { order, status: "cancelled", now });
    return toFxOrderDto(cancelled);
  });
}

export async function listFxOrders(deps: FxOrdersDeps, userId: string): Promise<FxOrder[]> {
  const account = await findActiveInternationalAccount(deps.db, userId);
  if (account === undefined) return [];
  const rows = await listAccountFxOrders(deps.db, account.id);
  return rows.map(toFxOrderDto);
}

export async function listLatestFxRates(db: Kysely<DB>): Promise<FxRatesResponse> {
  const { rows } = await sql<{ pair: keyof FxRates; rate: string; ts: Date | string }>`
    SELECT DISTINCT ON (pair) pair, rate::text AS rate, ts
    FROM fx_rates
    ORDER BY pair, ts DESC
  `.execute(db);
  const byPair = new Map<keyof FxRates, string>();
  let latestMs: number | null = null;
  for (const row of rows) {
    byPair.set(row.pair, row.rate);
    const tsMs = new Date(row.ts).getTime();
    if (latestMs === null || tsMs > latestMs) latestMs = tsMs;
  }
  return {
    rates: {
      EURUSD: byPair.get("EURUSD") ?? null,
      GBPUSD: byPair.get("GBPUSD") ?? null,
      USDJPY: byPair.get("USDJPY") ?? null,
    },
    asOf: latestMs === null ? null : new Date(latestMs).toISOString(),
  };
}
