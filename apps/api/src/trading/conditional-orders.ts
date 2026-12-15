import { randomUUID } from "node:crypto";

import {
  CONDITIONAL_ORDER_TTL_SESSIONS,
  CONDITIONAL_ORDERS_ACTIVE_MAX,
  type ConditionalKind,
  type ConditionalLeg,
  type ConditionalOrder,
  type ConditionalOrderCreateBody,
  type ConditionalStatus,
  type OrderExits,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  basePolicy,
  eligibleFromMs,
  instrumentRules,
  type RuleSet,
  type TradableInstrument,
  tradingDateOf,
  validateConditionalDraft,
} from "@gemtrade/trading-core";
import {
  addTradingSessions,
  AccountLockTimeout,
  cancelConditionalOrders,
  checkAccountCanTrade,
  type ConditionalOrderRow,
  countActiveConditionalOrders,
  findConditionalOrdersByRequest,
  insertConditionalOrders,
  listConditionalOrders,
  loadTradableInstrument,
  lockAccount,
  type LockedAccount,
  type NewConditionalOrder,
} from "@gemtrade/trading-store";
import type { Kysely, Transaction } from "kysely";

import { assertVnInstrument } from "../market/guards.js";
import { ProblemError } from "../problem.js";
import type { TradingDeps } from "./trading-deps.js";
import { toConditionalOrderDto } from "./views.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;

interface DraftLeg {
  readonly kind: ConditionalKind;
  readonly leg: ConditionalLeg;
}

/** Legs in a stable order (stop_loss first) so OCO rows and replays line up. */
export function legsOf(exits: OrderExits): readonly DraftLeg[] {
  const legs: DraftLeg[] = [];
  if (exits.stopLoss !== undefined) legs.push({ kind: "stop_loss", leg: exits.stopLoss });
  if (exits.takeProfit !== undefined) legs.push({ kind: "take_profit", leg: exits.takeProfit });
  return legs;
}

export async function lockAccountForConditional(trx: Transaction<DB>, accountId: string): Promise<LockedAccount> {
  try {
    return await lockAccount(trx, accountId);
  } catch (error) {
    if (error instanceof AccountLockTimeout) {
      throw new ProblemError(HTTP_SERVICE_UNAVAILABLE, "ACCOUNT_LOCK_TIMEOUT", "The account is busy; retry in a few seconds.");
    }
    throw error;
  }
}

/** R2: conditional orders exist on base accounts only (personal and competition). */
export function assertBaseAccount(account: Pick<LockedAccount, "id" | "kind">): void {
  if (account.kind !== "base") {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "CONDITIONAL_ACCOUNT_KIND",
      `Conditional orders are available on base accounts only; account ${account.id} is a ${account.kind} account.`,
    );
  }
}

/** Tick sizes and OCO ordering, through the same trading-core function the web client calls. */
export function assertValidDraft(input: {
  readonly legs: readonly DraftLeg[];
  readonly instrument: TradableInstrument;
  readonly rules: RuleSet;
}): void {
  const result = validateConditionalDraft({
    legs: input.legs.map(({ kind, leg }) => ({ kind, triggerPrice: leg.triggerPrice, limitPrice: leg.limitPrice ?? null })),
    instrument: input.instrument,
    rules: input.rules,
    side: "sell",
  });
  if (!result.ok) throw new ProblemError(HTTP_UNPROCESSABLE, result.code, result.detail);
}

/** Board lots are checked at creation, so a stop never fails on ORDER_QUANTITY_LOT_INVALID when it fires. */
function assertBoardLot(input: {
  readonly quantity: number;
  readonly instrument: TradableInstrument;
  readonly rules: RuleSet;
}): void {
  const { lotSize } = instrumentRules(input.instrument, input.rules);
  if (input.quantity % lotSize !== 0) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_QUANTITY_LOT_INVALID",
      `Quantity ${String(input.quantity)} must be a multiple of the ${String(lotSize)}-share board lot; round it down.`,
    );
  }
}

/** Counted under the account lock, so concurrent creates cannot pass the cap together (RF6). */
export async function assertConditionalCapacity(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly newLegs: number },
): Promise<void> {
  const active = await countActiveConditionalOrders(trx, input.accountId);
  if (active + input.newLegs > CONDITIONAL_ORDERS_ACTIVE_MAX) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "CONDITIONAL_LIMIT_REACHED",
      `Account has ${String(active)} active conditional orders; the limit is ${String(CONDITIONAL_ORDERS_ACTIVE_MAX)}. Cancel one before adding more.`,
    );
  }
}

export function buildConditionalRows(input: {
  readonly accountId: string;
  readonly clientRequestId: string;
  readonly symbol: string;
  readonly quantity: number;
  readonly legs: readonly DraftLeg[];
  readonly parentOrderId: string | null;
  readonly now: Date;
  readonly expiresOn: string;
}): NewConditionalOrder[] {
  const ocoGroupId = input.legs.length > 1 ? randomUUID() : null;
  const eligibleFrom = new Date(eligibleFromMs({ placedAtMs: input.now.getTime(), type: "LO" }));
  return input.legs.map(({ kind, leg }) => ({
    account_id: input.accountId,
    client_request_id: input.clientRequestId,
    symbol: input.symbol,
    kind,
    trigger_price: leg.triggerPrice,
    order_type: leg.orderType,
    limit_price: leg.limitPrice ?? null,
    qty: input.quantity,
    oco_group_id: ocoGroupId,
    parent_order_id: input.parentOrderId,
    created_at: input.now,
    eligible_from: eligibleFrom,
    expires_on: input.expiresOn,
    updated_at: input.now,
  }));
}

/** BR-137: last session the conditional may trigger on. */
export async function conditionalExpiryDate(db: Kysely<DB>, tradingDate: string): Promise<string> {
  return addTradingSessions(db, { from: tradingDate, sessions: CONDITIONAL_ORDER_TTL_SESSIONS });
}

async function loadBaseInstrument(db: Kysely<DB>, symbol: string): Promise<TradableInstrument> {
  const instrument = await loadTradableInstrument(db, symbol);
  if (instrument === undefined) throw new ProblemError(HTTP_UNPROCESSABLE, "UNKNOWN_SYMBOL", `Unknown symbol ${symbol}.`);
  assertVnInstrument(instrument);
  if (!basePolicy.allowsInstrument(instrument.kind) || instrument.status !== "listed" || instrument.exchange === "INDEX") {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_INSTRUMENT_NOT_TRADABLE",
      `Instrument ${instrument.symbol} cannot carry a conditional order on a base account.`,
    );
  }
  return instrument;
}

function sameRequest(existing: readonly ConditionalOrderRow[], body: ConditionalOrderCreateBody, legs: readonly DraftLeg[]): boolean {
  if (existing.length !== legs.length) return false;
  return legs.every(({ kind, leg }) => {
    const row = existing.find((candidate) => candidate.kind === kind);
    return (
      row !== undefined &&
      row.symbol === body.symbol &&
      row.qty === body.quantity &&
      row.trigger_price === leg.triggerPrice &&
      row.order_type === leg.orderType &&
      row.limit_price === (leg.limitPrice ?? null)
    );
  });
}

async function readSellableShares(trx: Transaction<DB>, input: { readonly accountId: string; readonly symbol: string }) {
  const row = await trx
    .selectFrom("positions")
    .select(["qty_available", "qty_pending"])
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .executeTakeFirst();
  return (row?.qty_available ?? 0) + (row?.qty_pending ?? 0);
}

export async function createConditionalOrders(
  deps: TradingDeps,
  request: { readonly accountId: string; readonly body: ConditionalOrderCreateBody },
): Promise<{ readonly conditionalOrders: ConditionalOrder[]; readonly created: boolean }> {
  const { accountId, body } = request;
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now);
  const legs = legsOf(body);
  const instrument = await loadBaseInstrument(deps.db, body.symbol);
  const rules = await deps.rules.forDate(tradingDate);
  const expiresOn = await conditionalExpiryDate(deps.db, tradingDate);
  return deps.db.transaction().execute(async (trx) => {
    const account = await lockAccountForConditional(trx, accountId);
    assertBaseAccount(account);
    const accountIssue = await checkAccountCanTrade(trx, { account, tradingDate });
    if (accountIssue !== null) throw new ProblemError(accountIssue.status, accountIssue.code, accountIssue.detail);
    const existing = await findConditionalOrdersByRequest(trx, { accountId, clientRequestId: body.clientRequestId });
    if (existing.length > 0) {
      if (!sameRequest(existing, body, legs)) {
        throw new ProblemError(
          HTTP_CONFLICT,
          "ORDER_IDEMPOTENCY_KEY_REUSED",
          `clientRequestId ${body.clientRequestId} was already used for a different conditional order; send a new clientRequestId.`,
        );
      }
      return { conditionalOrders: existing.map(toConditionalOrderDto), created: false };
    }
    assertValidDraft({ legs, instrument, rules });
    assertBoardLot({ quantity: body.quantity, instrument, rules });
    // BR-135: shares owned now or settling (T+2); no hold is placed.
    const sellable = await readSellableShares(trx, { accountId, symbol: instrument.symbol });
    if (body.quantity > sellable) {
      throw new ProblemError(
        HTTP_UNPROCESSABLE,
        "CONDITIONAL_POSITION_INSUFFICIENT",
        `You hold ${String(sellable)} ${instrument.symbol} shares (available + settling), fewer than ${String(body.quantity)}.`,
      );
    }
    await assertConditionalCapacity(trx, { accountId, newLegs: legs.length });
    const rows = await insertConditionalOrders(
      trx,
      buildConditionalRows({ accountId, clientRequestId: body.clientRequestId, symbol: instrument.symbol, quantity: body.quantity, legs, parentOrderId: null, now, expiresOn }),
    );
    return { conditionalOrders: rows.map(toConditionalOrderDto), created: true };
  });
}

export async function listAccountConditionalOrders(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly status?: ConditionalStatus },
): Promise<ConditionalOrder[]> {
  const rows = await listConditionalOrders(db, input);
  return rows.map(toConditionalOrderDto);
}

/** Cancels an active conditional and its OCO sibling; anything else is 409 CONDITIONAL_NOT_ACTIVE. */
export async function cancelConditionalOrder(
  deps: Pick<TradingDeps, "db" | "marketClock">,
  request: { readonly accountId: string; readonly conditionalOrderId: string },
): Promise<ConditionalOrder> {
  const now = deps.marketClock();
  return deps.db.transaction().execute(async (trx) => {
    await lockAccountForConditional(trx, request.accountId);
    const row = await trx
      .selectFrom("conditional_orders")
      .selectAll()
      .where("id", "=", request.conditionalOrderId)
      .where("account_id", "=", request.accountId)
      .forUpdate()
      .executeTakeFirst();
    if (row === undefined) {
      throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Conditional order ${request.conditionalOrderId} not found.`);
    }
    if (row.status !== "active") {
      throw new ProblemError(
        HTTP_CONFLICT,
        "CONDITIONAL_NOT_ACTIVE",
        `Conditional order ${row.id} is ${row.status}; only active conditional orders can be cancelled.`,
      );
    }
    await cancelConditionalOrders(
      trx,
      row.oco_group_id === null
        ? { ids: [row.id], reason: "user", now }
        : { ocoGroupId: row.oco_group_id, accountId: request.accountId, reason: "user", now },
    );
    const updated = await trx.selectFrom("conditional_orders").selectAll().where("id", "=", row.id).executeTakeFirstOrThrow();
    return toConditionalOrderDto(updated);
  });
}
