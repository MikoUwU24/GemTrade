import type { OrderSide, OrderStatus } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  type BarFeed,
  type BarInput,
  internationalPolicy,
  isEligibleBar,
  isUnseenEligibleBar,
  type MatchBar,
  matchInternationalOrder,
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

function matchUsOrderOnBar(order: OrderRow, input: { readonly bar: MatchBar; readonly rules: RuleSet }) {
  if (order.type !== "LO" && order.type !== "MKT") return null;
  return matchInternationalOrder(
    {
      side: order.side as OrderSide,
      type: order.type,
      quantity: order.qty,
      filledQuantity: order.filled_qty,
      limitPrice: order.limit_price,
      placedAt: order.placed_at,
      matchedThrough: order.matched_through,
    },
    input.bar,
    input.rules.us,
  );
}

async function applyMatchedUsFill(
  trx: Transaction<DB>,
  input: {
    readonly userId: string | null;
    readonly order: OrderRow;
    readonly matched: { readonly quantity: number; readonly price: number };
    readonly barStartMs: number;
    readonly rules: RuleSet;
    readonly now: Date;
  },
): Promise<FillTxOutcome> {
  const { order, matched, rules, now } = input;
  const availableOn =
    order.side === "buy"
      ? await loadSettlementDate(trx, {
          tradeDate: order.trading_date,
          days: rules.us.settlementDays,
          market: "us",
        })
      : order.trading_date;
  const outcome = internationalPolicy.fillPostings({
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
    fees: rules.usFees,
    lotSize: rules.us.lotSize,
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
        "unexpected non-international account on US order",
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
    const matched = matchUsOrderOnBar(order, { bar, rules: input.rules });
    if (matched === null) return { result: "no_match", ...EMPTY_FILL_META };
    return applyMatchedUsFill(trx, {
      userId: account.userId,
      order,
      matched,
      barStartMs: input.bar.startMs,
      rules: input.rules,
      now,
    });
  });
}
