import { randomUUID } from "node:crypto";

import {
  marketSchema,
  type OrderSide,
  type OrderType,
  type ProblemCode,
  quoteUnitsOf,
  seasonCurrency,
  seasonStatus,
  type SessionPhase,
  splitMarketSymbol,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  basePolicy,
  eligibleFromMs,
  internationalPolicy,
  type InternationalPolicy,
  type IntlMarketLimits,
  type IntlMarketPolicy,
  type PriceLimits,
  type RuleSet,
  type TradableInstrument,
} from "@gemtrade/trading-core";
import type { Transaction } from "kysely";

import { type LockedAccount, readBalances } from "./accounts.js";
import { postJournal } from "./journal.js";
import { insertOrder, type OrderRow } from "./orders.js";

const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;

export interface PlaceBaseOrderFailure {
  readonly ok: false;
  readonly status: typeof HTTP_CONFLICT | typeof HTTP_UNPROCESSABLE;
  readonly code: ProblemCode;
  readonly detail: string;
}

export type PlaceBaseOrderResult = { readonly ok: true; readonly order: OrderRow } | PlaceBaseOrderFailure;

export interface BaseOrderDraft {
  readonly clientOrderId: string;
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly quantity: number;
  readonly limitPrice: number | null;
}

export interface BaseOrderContext {
  readonly instrument: TradableInstrument;
  readonly phase: SessionPhase;
  readonly limits: PriceLimits;
  readonly rules: RuleSet;
}

/** US orders use `internationalPolicyFor`; XETRA, LSE, Paris and TSE use `intlMarketPolicyFor` (S16). */
export type AnyInternationalPolicy = InternationalPolicy | IntlMarketPolicy;

export interface InternationalOrderContext {
  readonly instrument: TradableInstrument;
  readonly phase: SessionPhase;
  /** `ceiling` / `floor` only for markets with daily limits (TSE). */
  readonly limits: IntlMarketLimits;
  readonly rules: RuleSet;
  readonly policy?: AnyInternationalPolicy;
}

function conflict(code: ProblemCode, detail: string): PlaceBaseOrderFailure {
  return { ok: false, status: HTTP_CONFLICT, code, detail };
}

async function seasonGate(
  trx: Transaction<DB>,
  seasonId: string | null,
  tradingDate: string,
): Promise<PlaceBaseOrderFailure | null> {
  if (seasonId === null) {
    return conflict("SEASON_NOT_RUNNING", "Competition account is not linked to a season.");
  }
  const season = await trx
    .selectFrom("seasons")
    .select(["starts_on", "ends_on", "cancelled_at"])
    .where("id", "=", seasonId)
    .executeTakeFirst();
  const status =
    season === undefined
      ? "unknown"
      : seasonStatus(
          {
            startsOn: season.starts_on,
            endsOn: season.ends_on,
            cancelledAt: season.cancelled_at === null ? null : season.cancelled_at.toISOString(),
          },
          tradingDate,
        );
  if (status === "running") return null;
  return conflict(
    "SEASON_NOT_RUNNING",
    `Season ${seasonId} is not running (status: ${status}); orders are allowed only during a running season.`,
  );
}

/**
 * Account-level guards shared by every order path (base, futures, conditional trigger):
 * an inactive account or a competition account outside its running season cannot trade.
 */
export async function checkAccountCanTrade(
  trx: Transaction<DB>,
  input: { readonly account: LockedAccount; readonly tradingDate: string },
): Promise<PlaceBaseOrderFailure | null> {
  const { account, tradingDate } = input;
  if (account.status !== "active") {
    return conflict("ACCOUNT_STATUS_INACTIVE", `Account ${account.id} is ${account.status}.`);
  }
  if (account.purpose === "competition") {
    return seasonGate(trx, account.seasonId, tradingDate);
  }
  return null;
}

/**
 * BR-199: a season trades one market in one currency, so an LSE line quoted in USD or EUR
 * (`CPG.L`) is refused too: the account has no wallet to pay for it.
 */
async function checkSeasonInstrument(
  trx: Transaction<DB>,
  input: { readonly account: LockedAccount; readonly symbol: string },
): Promise<PlaceBaseOrderFailure | null> {
  const { account, symbol } = input;
  if (account.seasonId === null) return null;
  const season = await trx
    .selectFrom("seasons")
    .select("market")
    .where("id", "=", account.seasonId)
    .executeTakeFirstOrThrow();
  const seasonMarket = marketSchema.parse(season.market);
  const currency = seasonCurrency(seasonMarket);
  if (splitMarketSymbol(symbol).market === seasonMarket && quoteUnitsOf(symbol).currency === currency) return null;
  return {
    ok: false,
    status: HTTP_UNPROCESSABLE,
    code: "SEASON_MARKET_MISMATCH",
    detail: `${symbol} cannot be traded in this season: it accepts only ${seasonMarket} symbols quoted in ${currency}.`,
  };
}

async function postHoldJournal(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly order: OrderRow;
    readonly holdCash: number;
    readonly tradingDate: string;
    readonly now: Date;
    readonly policy: typeof basePolicy | AnyInternationalPolicy;
  },
): Promise<void> {
  const { order, policy } = input;
  const postings = policy.holdPostings({
    accountId: input.accountId,
    symbol: order.symbol,
    side: order.side as OrderSide,
    quantity: order.qty,
    holdCash: input.holdCash,
  });
  if (postings.length === 0) return;
  await postJournal(trx, {
    accountId: input.accountId,
    kind: "order_hold",
    refType: "order",
    refId: order.id,
    tradingDate: input.tradingDate,
    occurredAt: input.now,
    idempotencyKey: `hold:${order.id}`,
    postings,
  });
}

/**
 * Checks and places a base-account order (BR-33…45) and posts its hold journal.
 * Caller holds the account lock (`lockAccount`) inside `trx`; idempotency by client id is the caller's job.
 */
export async function placeBaseOrderInTx(
  trx: Transaction<DB>,
  input: {
    readonly account: LockedAccount;
    readonly draft: BaseOrderDraft;
    readonly context: BaseOrderContext;
    readonly fingerprint: string;
    readonly now: Date;
    readonly tradingDate: string;
    readonly origin: "user" | "conditional";
  },
): Promise<PlaceBaseOrderResult> {
  const { account, draft, context, fingerprint, now, tradingDate } = input;
  const accountIssue = await checkAccountCanTrade(trx, { account, tradingDate });
  if (accountIssue !== null) return accountIssue;
  const { instrument, phase, limits, rules } = context;
  const balances = await readBalances(trx, { accountId: account.id, symbol: instrument.symbol });
  const check = basePolicy.checkOrder({ draft, instrument, phase, limits, rules, balances });
  if (!check.ok) return { ok: false, status: HTTP_UNPROCESSABLE, code: check.code, detail: check.detail };
  const order = await insertOrder(trx, {
    id: randomUUID(),
    account_id: account.id,
    client_order_id: draft.clientOrderId,
    symbol: instrument.symbol,
    market: instrument.exchange,
    side: draft.side,
    type: draft.type,
    qty: draft.quantity,
    limit_price: draft.limitPrice,
    hold_price: check.holdPrice,
    held_cash_remaining: check.holdCash,
    request_fingerprint: fingerprint,
    placed_at: now,
    eligible_from: new Date(eligibleFromMs({ placedAtMs: now.getTime(), type: draft.type })),
    trading_date: tradingDate,
    origin: input.origin,
  });
  await postHoldJournal(trx, { accountId: account.id, order, holdCash: check.holdCash, tradingDate, now, policy: basePolicy });
  return { ok: true, order };
}

/**
 * Checks and places an international-account US order (BR-178..190) and posts its wallet/security hold journal.
 * Caller holds the account lock (`lockAccount`) inside `trx`; idempotency by client id is the caller's job.
 */
export async function placeInternationalOrderInTx(
  trx: Transaction<DB>,
  input: {
    readonly account: LockedAccount;
    readonly draft: BaseOrderDraft;
    readonly context: InternationalOrderContext;
    readonly fingerprint: string;
    readonly now: Date;
    readonly tradingDate: string;
  },
): Promise<PlaceBaseOrderResult> {
  const { account, draft, context, fingerprint, now, tradingDate } = input;
  const accountIssue = await checkAccountCanTrade(trx, { account, tradingDate });
  if (accountIssue !== null) return accountIssue;
  const { instrument, phase, limits, rules } = context;
  const seasonIssue = await checkSeasonInstrument(trx, { account, symbol: instrument.symbol });
  if (seasonIssue !== null) return seasonIssue;
  const policy = context.policy ?? internationalPolicy;
  // Read strictly the instrument's wallet currency (USD); never pool EUR/GBP/JPY (RF12).
  const balances = await readBalances(trx, {
    accountId: account.id,
    symbol: instrument.symbol,
    cashUnit: policy.cashUnit,
  });
  const check = policy.checkOrder({ draft, instrument, phase, limits, rules, balances });
  if (!check.ok) return { ok: false, status: HTTP_UNPROCESSABLE, code: check.code, detail: check.detail };
  const order = await insertOrder(trx, {
    id: randomUUID(),
    account_id: account.id,
    client_order_id: draft.clientOrderId,
    symbol: instrument.symbol,
    market: instrument.exchange,
    side: draft.side,
    type: draft.type,
    qty: draft.quantity,
    limit_price: draft.limitPrice,
    hold_price: check.holdPrice,
    held_cash_remaining: check.holdCash,
    request_fingerprint: fingerprint,
    placed_at: now,
    eligible_from: now,
    trading_date: tradingDate,
    origin: "user",
  });
  await postHoldJournal(trx, { accountId: account.id, order, holdCash: check.holdCash, tradingDate, now, policy });
  return { ok: true, order };
}
