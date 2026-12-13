import { quoteSchema } from "@gemtrade/contracts";
import type { OrderSide, OrderType } from "@gemtrade/contracts";
import { type BarInput, instrumentRules, matchMarketOrderNow, tradingDateOf } from "@gemtrade/trading-core";
import { loadPriceLimits, loadTradableInstrument, type OrderRow } from "@gemtrade/trading-store";

import { publishOrderChanged, publishUserNotification } from "../publish.js";
import { parseJsonMessage } from "../safe-json.js";
import { commitFillTransaction } from "./apply-bar-fill.js";
import type { FillResult, FillTxOutcome, MatcherDeps } from "./matcher-deps.js";
import { commitFuturesFillTransaction, loadFuturesContractOrWarn } from "./apply-futures-fill.js";

async function loadMarketInputs(
  deps: MatcherDeps,
  symbol: string,
  tradingDate: string,
): Promise<{ readonly lastPrice: number; readonly referenceBar: BarInput } | null> {
  const rawQuote = await deps.redis.hget(`quote:${symbol}`, "json");
  if (rawQuote === null) return null;
  const quote = parseJsonMessage(quoteSchema, rawQuote);
  if (quote === null) {
    deps.log.warn({ symbol }, "malformed quote in Valkey; MKT order waits for bars");
    return null;
  }

  const latestBar = await deps.db
    .selectFrom("ohlcv_1m")
    .select(["ts", "open", "high", "low", "close", "volume"])
    .where("symbol", "=", symbol)
    .orderBy("ts", "desc")
    .limit(1)
    .executeTakeFirst();
  if (latestBar === undefined || tradingDateOf(latestBar.ts) !== tradingDate) return null;

  return {
    lastPrice: quote.px,
    referenceBar: {
      startMs: latestBar.ts.getTime(),
      open: latestBar.open,
      high: latestBar.high,
      low: latestBar.low,
      close: latestBar.close,
      volume: latestBar.volume,
    },
  };
}

async function dispatchMarketFill(
  deps: MatcherDeps,
  input: {
    readonly accountId: string;
    readonly orderId: string;
    readonly instrument: Awaited<ReturnType<typeof loadTradableInstrument>> & {};
    readonly rules: Awaited<ReturnType<MatcherDeps["rules"]>>;
    readonly limits: NonNullable<Awaited<ReturnType<typeof loadPriceLimits>>>;
    readonly marketInputs: { readonly lastPrice: number; readonly referenceBar: BarInput };
  },
): Promise<FillTxOutcome> {
  const { accountId, orderId, instrument, rules, limits, marketInputs } = input;
  const makeDraft = (lotSize: number) => (order: OrderRow) =>
    matchMarketOrderNow({
      order: {
        side: order.side as OrderSide,
        type: order.type as OrderType,
        quantity: order.qty,
        filledQuantity: order.filled_qty,
        limitPrice: order.limit_price,
        eligibleFromMs: order.eligible_from.getTime(),
        tradingDate: order.trading_date,
      },
      lastPrice: marketInputs.lastPrice,
      referenceBar: marketInputs.referenceBar,
      context: { lotSize, matching: rules.matching, limits },
    });

  if (instrument.kind === "future") {
    const contract = await loadFuturesContractOrWarn(deps, { orderId, symbol: instrument.symbol });
    if (contract === undefined) return { result: "closed", userId: null, status: null, notificationId: null };
    return commitFuturesFillTransaction(deps, {
      accountId,
      orderId,
      rules,
      contract,
      computeDraft: makeDraft(rules.futures.lotSize),
    });
  }
  const { lotSize, settlementDays } = instrumentRules(instrument, rules);
  return commitFillTransaction(deps, {
    accountId,
    orderId,
    rules,
    limits,
    lotSize,
    settlementDays,
    computeDraft: makeDraft(lotSize),
  });
}

export async function fillMarketOrderNow(deps: MatcherDeps, orderId: string): Promise<FillResult> {
  const orderHead = await deps.db
    .selectFrom("orders")
    .select(["account_id", "symbol", "trading_date", "status", "type", "filled_qty"])
    .where("id", "=", orderId)
    .executeTakeFirst();
  if (
    orderHead === undefined || orderHead.type !== "MKT" || orderHead.filled_qty !== 0 ||
    (orderHead.status !== "open" && orderHead.status !== "partially_filled")
  ) {
    return "closed";
  }

  const instrument = await loadTradableInstrument(deps.db, orderHead.symbol);
  if (instrument === undefined) return "closed";
  // US MKT orders fill strictly on the next eligible bar (BR-182/BR-184, RF8), never immediately on placement.
  if (instrument.market !== "vn") return "no_match";
  const marketInputs = await loadMarketInputs(deps, orderHead.symbol, orderHead.trading_date);
  if (marketInputs === null) return "no_match";
  const rules = await deps.rules(orderHead.trading_date);
  const limits = await loadPriceLimits(deps.db, { instrument, tradingDate: orderHead.trading_date, rules });
  if (limits === null) return "no_match";

  const txOutcome = await dispatchMarketFill(deps, {
    accountId: orderHead.account_id,
    orderId,
    instrument,
    rules,
    limits,
    marketInputs,
  });
  if (txOutcome.result === "filled" && txOutcome.status !== null) {
    await publishOrderChanged({
      redis: deps.redis, userId: txOutcome.userId, orderId, status: txOutcome.status, log: deps.log,
    });
    await publishUserNotification({
      redis: deps.redis,
      userId: txOutcome.userId,
      notificationId: txOutcome.notificationId,
      type: "order_filled",
      log: deps.log,
    });
  }
  return txOutcome.result;
}
