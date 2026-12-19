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
  type OrderSide,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  basePolicy,
  closingSide,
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
  loadFuturesContract,
  loadTradableInstrument,
  lockAccount,
  type LockedAccount,
  lockFuturesPosition,
  type NewConditionalOrder,
  resolveFuturesAlias,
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

const CONDITIONAL_ACCOUNT_KINDS: readonly string[] = ["base", "derivatives"];

/** R2 superseded by FR1: base and derivatives accounts; international stays out. */
export function assertConditionalAccount(account: Pick<LockedAccount, "id" | "kind">): void {
  if (!CONDITIONAL_ACCOUNT_KINDS.includes(account.kind)) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "CONDITIONAL_ACCOUNT_KIND",
      `Conditional orders are available on base and derivatives accounts only; account ${account.id} is a ${account.kind} account.`,
    );
  }
}

/** Tick sizes and OCO ordering, through the same trading-core function the web client calls. */
export function assertValidDraft(input: {
  readonly legs: readonly DraftLeg[];
  readonly instrument: TradableInstrument;
  readonly rules: RuleSet;
  readonly side: OrderSide;
}): void {
  const result = validateConditionalDraft({
    legs: input.legs.map(({ kind, leg }) => ({ kind, triggerPrice: leg.triggerPrice, limitPrice: leg.limitPrice ?? null })),
    instrument: input.instrument,
    rules: input.rules,
    side: input.side,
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
  readonly side: OrderSide;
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
    side: input.side,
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

/** FR3: never past the contract's last trading date; conditionals do not roll with the alias. */
export async function futuresConditionalExpiryDate(
  db: Kysely<DB>,
  input: { readonly tradingDate: string; readonly symbol: string },
): Promise<string> {
  const [sessions, contract] = await Promise.all([
    conditionalExpiryDate(db, input.tradingDate),
    loadFuturesContract(db, input.symbol),
  ]);
  if (contract === undefined) return sessions;
  return contract.lastTradingDate < sessions ? contract.lastTradingDate : sessions;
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

interface ConditionalTarget {
  readonly instrument: TradableInstrument;
  readonly side: OrderSide;
  readonly expiresOn: string;
}

async function resolveTargetSymbol(
  db: Kysely<DB>,
  input: { readonly accountKind: string; readonly symbol: string; readonly tradingDate: string },
): Promise<string | null> {
  if (input.accountKind !== "derivatives") return input.symbol;
  const resolved = await resolveFuturesAlias(db, { symbol: input.symbol, tradingDate: input.tradingDate });
  return resolved?.contract ?? null;
}

function sameRequest(
  existing: readonly ConditionalOrderRow[],
  input: { readonly symbol: string; readonly quantity: number; readonly legs: readonly DraftLeg[] },
): boolean {
  if (existing.length !== input.legs.length) return false;
  return input.legs.every(({ kind, leg }) => {
    const row = existing.find((candidate) => candidate.kind === kind);
    return (
      row !== undefined &&
      row.symbol === input.symbol &&
      row.qty === input.quantity &&
      row.trigger_price === leg.triggerPrice &&
      row.order_type === leg.orderType &&
      row.limit_price === (leg.limitPrice ?? null)
    );
  });
}

async function findIdempotentReplay(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly clientRequestId: string;
    readonly resolvedSymbol: string | null;
    readonly quantity: number;
    readonly legs: readonly DraftLeg[];
  },
): Promise<ConditionalOrder[] | null> {
  const existing = await findConditionalOrdersByRequest(trx, {
    accountId: input.accountId,
    clientRequestId: input.clientRequestId,
  });
  if (existing.length === 0) return null;
  if (
    input.resolvedSymbol === null ||
    !sameRequest(existing, { symbol: input.resolvedSymbol, quantity: input.quantity, legs: input.legs })
  ) {
    throw new ProblemError(
      HTTP_CONFLICT,
      "ORDER_IDEMPOTENCY_KEY_REUSED",
      `clientRequestId ${input.clientRequestId} was already used for a different conditional order; send a new clientRequestId.`,
    );
  }
  return existing.map(toConditionalOrderDto);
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

async function loadBaseTarget(
  trx: Transaction<DB>,
  input: {
    readonly db: Kysely<DB>;
    readonly accountId: string;
    readonly body: ConditionalOrderCreateBody;
    readonly rules: RuleSet;
    readonly tradingDate: string;
  },
): Promise<ConditionalTarget> {
  const [instrument, expiresOn] = await Promise.all([
    loadBaseInstrument(input.db, input.body.symbol),
    conditionalExpiryDate(input.db, input.tradingDate),
  ]);
  assertBoardLot({ quantity: input.body.quantity, instrument, rules: input.rules });
  // BR-135: shares owned now or settling (T+2); no hold is placed.
  const sellable = await readSellableShares(trx, { accountId: input.accountId, symbol: instrument.symbol });
  if (input.body.quantity > sellable) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "CONDITIONAL_POSITION_INSUFFICIENT",
      `You hold ${String(sellable)} ${instrument.symbol} shares (available + settling), fewer than ${String(input.body.quantity)}.`,
    );
  }
  return { instrument, side: "sell", expiresOn };
}

async function loadFuturesTarget(
  trx: Transaction<DB>,
  input: {
    readonly db: Kysely<DB>;
    readonly accountId: string;
    readonly symbol: string;
    readonly quantity: number;
    readonly tradingDate: string;
  },
): Promise<ConditionalTarget> {
  const instrument = await loadTradableInstrument(input.db, input.symbol);
  if (instrument?.kind !== "future" || instrument.status !== "listed") {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "ORDER_INSTRUMENT_NOT_TRADABLE",
      `Instrument ${input.symbol} cannot carry a conditional order on a derivatives account.`,
    );
  }
  const position = await lockFuturesPosition(trx, { accountId: input.accountId, symbol: instrument.symbol });
  const side = closingSide(position.netQuantity);
  if (side === null || input.quantity > Math.abs(position.netQuantity)) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "CONDITIONAL_POSITION_INSUFFICIENT",
      `Open position in ${instrument.symbol} is ${String(position.netQuantity)} contracts; a conditional order of ${String(input.quantity)} cannot close more than that.`,
    );
  }
  const expiresOn = await futuresConditionalExpiryDate(input.db, {
    tradingDate: input.tradingDate,
    symbol: instrument.symbol,
  });
  return { instrument, side, expiresOn };
}

async function executeCreateConditionalTx(
  trx: Transaction<DB>,
  input: {
    readonly deps: TradingDeps;
    readonly accountId: string;
    readonly body: ConditionalOrderCreateBody;
    readonly legs: readonly DraftLeg[];
    readonly rules: RuleSet;
    readonly now: Date;
    readonly tradingDate: string;
  },
): Promise<{ readonly conditionalOrders: ConditionalOrder[]; readonly created: boolean }> {
  const { deps, accountId, body, legs, rules, now, tradingDate } = input;
  const account = await lockAccountForConditional(trx, accountId);
  assertConditionalAccount(account);
  const accountIssue = await checkAccountCanTrade(trx, { account, tradingDate });
  if (accountIssue !== null) throw new ProblemError(accountIssue.status, accountIssue.code, accountIssue.detail);
  const resolvedSymbol = await resolveTargetSymbol(deps.db, { accountKind: account.kind, symbol: body.symbol, tradingDate });
  const replayed = await findIdempotentReplay(trx, {
    accountId, clientRequestId: body.clientRequestId, resolvedSymbol, quantity: body.quantity, legs,
  });
  if (replayed !== null) return { conditionalOrders: replayed, created: false };
  if (resolvedSymbol === null) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "ORDER_CONTRACT_UNRESOLVED", `No live futures contract for ${body.symbol} on ${tradingDate}.`);
  }
  const target =
    account.kind === "derivatives"
      ? await loadFuturesTarget(trx, { db: deps.db, accountId, symbol: resolvedSymbol, quantity: body.quantity, tradingDate })
      : await loadBaseTarget(trx, { db: deps.db, accountId, body, rules, tradingDate });
  assertValidDraft({ legs, instrument: target.instrument, rules, side: target.side });
  await assertConditionalCapacity(trx, { accountId, newLegs: legs.length });
  const rows = await insertConditionalOrders(
    trx,
    buildConditionalRows({
      accountId, clientRequestId: body.clientRequestId, symbol: target.instrument.symbol, side: target.side,
      quantity: body.quantity, legs, parentOrderId: null, now, expiresOn: target.expiresOn,
    }),
  );
  return { conditionalOrders: rows.map(toConditionalOrderDto), created: true };
}

export async function createConditionalOrders(
  deps: TradingDeps,
  request: { readonly accountId: string; readonly body: ConditionalOrderCreateBody },
): Promise<{ readonly conditionalOrders: ConditionalOrder[]; readonly created: boolean }> {
  const { accountId, body } = request;
  const now = deps.marketClock();
  const tradingDate = tradingDateOf(now);
  const legs = legsOf(body);
  const rules = await deps.rules.forDate(tradingDate);
  return deps.db.transaction().execute((trx) =>
    executeCreateConditionalTx(trx, { deps, accountId, body, legs, rules, now, tradingDate }),
  );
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
