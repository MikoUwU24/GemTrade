import type { InternationalMarket, OrderSide, OrderStatus } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  type BarFeed,
  type BarInput,
  type FillInput,
  type FillOutcome,
  internationalPolicy,
  intlMarketPolicyFor,
  type IntlRuleMarket,
  isEligibleBar,
  isUnseenEligibleBar,
  type MatchBar,
  matchInternationalOrder,
  matchOrderInBand,
  type PendingUsOrder,
  type PriceBand,
  type RuleSet,
  usBarEnd,
} from "@gemtrade/trading-core";
import {
  advanceOrderMatchedThrough,
  loadSettlementDate,
  lockAccount,
  lockOrder,
  type OrderRow,
} from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

import { persistFill } from "./persist-fill.js";
import { recordOrderFilledNotification } from "./fill-notification.js";
import type { FillTxOutcome, MatcherDeps } from "./matcher-deps.js";

const EMPTY_FILL_META = { userId: null, status: null, notificationId: null } as const;

export interface InternationalFillTxInput {
  readonly accountId: string;
  readonly orderId: string;
  readonly rules: RuleSet;
  readonly bar: BarInput;
  readonly feed: BarFeed;
  /** Absent means `us` (S15 callers). */
  readonly market?: InternationalMarket;
  /** instruments.ftt: Paris buys pay the FTT (BR-181). */
  readonly ftt?: boolean;
  /** TSE daily band of the order's trading date (BR-186); null on markets without limits. */
  readonly band?: PriceBand | null;
}

function toMatchBar(input: Pick<InternationalFillTxInput, "bar" | "feed">): MatchBar {
  return {
    start: new Date(input.bar.startMs),
    open: input.bar.open,
    high: input.bar.high,
    low: input.bar.low,
    volume: input.bar.volume,
    feed: input.feed,
  };
}

function pendingOrderOf(order: OrderRow): PendingUsOrder | null {
  if (order.type !== "LO" && order.type !== "MKT") return null;
  return {
    side: order.side as OrderSide,
    type: order.type,
    quantity: order.qty,
    filledQuantity: order.filled_qty,
    limitPrice: order.limit_price,
    placedAt: order.placed_at,
    matchedThrough: order.matched_through,
  };
}

function matchOrderForMarket(
  order: OrderRow,
  input: { readonly bar: MatchBar; readonly rules: RuleSet; readonly market: IntlRuleMarket | null; readonly band: PriceBand | null },
) {
  const pending = pendingOrderOf(order);
  if (pending === null) return null;
  if (input.market === null) return matchInternationalOrder(pending, input.bar, input.rules.us);
  const context = { rules: input.rules.intl[input.market].rules };
  return matchOrderInBand(pending, input.bar, input.band === null ? context : { ...context, band: input.band });
}

interface MarketFillRules {
  readonly settlementDays: number;
  readonly fillPostings: (input: Omit<FillInput<unknown>, "fees" | "lotSize">) => FillOutcome;
}

/** Fees, lot size, settlement days and wallet of the order's market (US keeps the S15 policy). */
function marketFillRules(input: { readonly rules: RuleSet; readonly market: IntlRuleMarket | null; readonly symbol: string; readonly ftt: boolean }): MarketFillRules {
  const { rules, market } = input;
  if (market === null) {
    return {
      settlementDays: rules.us.settlementDays,
      fillPostings: (fill) => internationalPolicy.fillPostings({ ...fill, fees: rules.usFees, lotSize: rules.us.lotSize }),
    };
  }
  const policy = intlMarketPolicyFor({ market, symbol: input.symbol, ftt: input.ftt });
  const marketRules = rules.intl[market];
  return {
    settlementDays: marketRules.rules.settlementDays,
    fillPostings: (fill) => policy.fillPostings({ ...fill, fees: marketRules.fees, lotSize: marketRules.rules.lotSize }),
  };
}

async function applyMatchedFill(
  trx: Transaction<DB>,
  input: {
    readonly userId: string | null;
    readonly order: OrderRow;
    readonly matched: { readonly quantity: number; readonly price: number };
    readonly barStartMs: number;
    readonly market: InternationalMarket;
    readonly fillRules: MarketFillRules;
    readonly now: Date;
  },
): Promise<FillTxOutcome> {
  const { order, matched, fillRules, now } = input;
  const availableOn =
    order.side === "buy"
      ? await loadSettlementDate(trx, {
          tradeDate: order.trading_date,
          days: fillRules.settlementDays,
          market: input.market,
        })
      : order.trading_date;
  const outcome = fillRules.fillPostings({
    accountId: order.account_id,
    symbol: order.symbol,
    side: order.side as OrderSide,
    fill: matched,
    order: {
      quantity: order.qty,
      filledQuantity: order.filled_qty,
      holdPrice: order.hold_price,
      heldCashRemaining: order.held_cash_remaining,
    },
    availableOn,
  });
  const draft = { barStartMs: input.barStartMs, quantity: matched.quantity, price: matched.price };
  const updated = await persistFill(trx, { order, draft, outcome, now });
  if (updated === null) return { result: "duplicate", ...EMPTY_FILL_META };
  const notificationId = await recordOrderFilledNotification(trx, {
    userId: input.userId,
    order: updated,
    barTs: new Date(input.barStartMs),
    fillPrice: matched.price,
    now,
  });
  return { result: "filled", userId: input.userId, status: updated.status as OrderStatus, notificationId };
}

export async function commitInternationalFillTransaction(
  deps: MatcherDeps,
  input: InternationalFillTxInput,
): Promise<FillTxOutcome> {
  const now = deps.now();
  return deps.db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, input.accountId);
    if (account.kind !== "international") {
      deps.log.warn(
        { accountId: input.accountId, orderId: input.orderId, kind: account.kind },
        "unexpected non-international account on an international order",
      );
      return { result: "closed", ...EMPTY_FILL_META };
    }
    const order = await lockOrder(trx, input.orderId);
    if (order === undefined || (order.status !== "open" && order.status !== "partially_filled")) {
      return { result: "closed", ...EMPTY_FILL_META };
    }
    const bar = toMatchBar(input);
    const watermark = { placedAt: order.placed_at, matchedThrough: order.matched_through };
    if (!isUnseenEligibleBar(watermark, bar)) {
      // Started before the order (BR-182), or inside a window already matched from either stream (I4).
      return { result: isEligibleBar(order.placed_at, bar) ? "duplicate" : "no_match", ...EMPTY_FILL_META };
    }
    await advanceOrderMatchedThrough(trx, { orderId: order.id, matchedThrough: usBarEnd(bar) });
    const market = input.market ?? "us";
    const ruleMarket = market === "us" ? null : market;
    const matched = matchOrderForMarket(order, { bar, rules: input.rules, market: ruleMarket, band: input.band ?? null });
    if (matched === null) return { result: "no_match", ...EMPTY_FILL_META };
    return applyMatchedFill(trx, {
      userId: account.userId,
      order,
      matched,
      barStartMs: input.bar.startMs,
      market,
      fillRules: marketFillRules({ rules: input.rules, market: ruleMarket, symbol: order.symbol, ftt: input.ftt ?? false }),
      now,
    });
  });
}
