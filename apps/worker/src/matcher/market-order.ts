import { quoteSchema } from "@gemtrade/contracts";
import type { OrderSide, OrderType } from "@gemtrade/contracts";
import { type BarInput, instrumentRules, matchMarketOrderNow, tradingDateOf } from "@gemtrade/trading-core";
import { loadPriceLimits, loadTradableInstrument } from "@gemtrade/trading-store";

import { publishOrderChanged } from "../publish.js";
import { parseJsonMessage } from "../safe-json.js";
import { commitFillTransaction, type FillResult, type MatcherDeps } from "./apply-bar-fill.js";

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

  const marketInputs = await loadMarketInputs(deps, orderHead.symbol, orderHead.trading_date);
  if (marketInputs === null) return "no_match";
  const instrument = await loadTradableInstrument(deps.db, orderHead.symbol);
  if (instrument === undefined) return "closed";
  const rules = await deps.rules(orderHead.trading_date);
  const limits = await loadPriceLimits(deps.db, { instrument, tradingDate: orderHead.trading_date, rules });
  if (limits === null) return "no_match";
  const { lotSize, settlementDays } = instrumentRules(instrument, rules);

  const txOutcome = await commitFillTransaction(deps, {
    accountId: orderHead.account_id,
    orderId,
    rules,
    limits,
    lotSize,
    settlementDays,
    computeDraft: (order) =>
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
      }),
  });
  if (txOutcome.result === "filled" && txOutcome.status !== null) {
    await publishOrderChanged({
      redis: deps.redis, userId: txOutcome.userId, orderId, status: txOutcome.status, log: deps.log,
    });
  }
  return txOutcome.result;
}
