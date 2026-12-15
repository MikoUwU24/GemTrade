import {
  SYMBOL_MAX_LENGTH,
  chartOverlaySchema, type ChartOverlay, orderSideSchema, problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { estimateLiquidationPrice, tickSizeAt, tradingDateOf } from "@gemtrade/trading-core";
import { loadRuleSet, type LockedAccount, readFuturesAccountState, resolveFuturesAlias } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { type Kysely, sql } from "kysely";
import { z } from "zod";

import { requireVerifiedUser } from "../auth/session.js";
import { listCalendarEvents } from "../calendar/queries.js";
import { InstrumentNotFound } from "../problem.js";
import { listOpenFuturesSymbols, readFuturesMarks } from "./marks.js";
import { requireOwnedAccount } from "./owned-account.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const YEARS_BACK = 3;
const YEARS_FORWARD = 1;
const ISO_DATE_LENGTH = 10;
const accountParamsSchema = z.object({ accountId: z.uuid() });
const overlayQuerySchema = z.object({ symbol: z.string().trim().min(1).max(SYMBOL_MAX_LENGTH).transform((symbol) => symbol.toUpperCase()) });

interface OverlayDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
}

function shiftedDate(now: Date, years: number): string {
  const date = new Date(`${tradingDateOf(now)}T00:00:00.000Z`);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return date.toISOString().slice(0, ISO_DATE_LENGTH);
}

async function loadBasePosition(db: Kysely<DB>, accountId: string, symbol: string): Promise<ChartOverlay["position"]> {
  const row = await db.selectFrom("positions")
    .select(["qty_available", "qty_held", "qty_pending", "avg_cost"])
    .where("account_id", "=", accountId).where("symbol", "=", symbol).executeTakeFirst();
  if (row === undefined) return null;
  return { quantity: row.qty_available + row.qty_held + row.qty_pending, avgPrice: row.avg_cost };
}

async function loadPendingOrders(db: Kysely<DB>, account: LockedAccount, symbol: string): Promise<ChartOverlay["pendingOrders"]> {
  const rows = await db.selectFrom("orders")
    .select(["id", "side", "type", "limit_price", "qty", "filled_qty", "status"])
    .where("account_id", "=", account.id).where("symbol", "=", symbol)
    .where("status", "in", ["open", "partially_filled"]).execute();
  return rows.map((row) => ({
    id: row.id, side: row.side as ChartOverlay["pendingOrders"][number]["side"],
    type: row.type as ChartOverlay["pendingOrders"][number]["type"],
    limitPrice: row.limit_price, remainingQuantity: row.qty - row.filled_qty,
    status: row.status as ChartOverlay["pendingOrders"][number]["status"],
    replaceable: row.status === "open" && row.filled_qty === 0 && row.type === "LO" && (account.kind === "base" || account.kind === "derivatives"),
  }));
}

async function loadConditionalOrders(db: Kysely<DB>, accountId: string, symbol: string): Promise<ChartOverlay["conditionalOrders"]> {
  const rows = await db.selectFrom("conditional_orders")
    .select(["id", "side", "kind", "trigger_price", "limit_price", "qty", "oco_group_id"])
    .where("account_id", "=", accountId).where("symbol", "=", symbol).where("status", "=", "active").execute();
  return rows.map((row) => ({
    id: row.id, side: orderSideSchema.parse(row.side), kind: row.kind as ChartOverlay["conditionalOrders"][number]["kind"],
    triggerPrice: row.trigger_price, limitPrice: row.limit_price, quantity: row.qty, ocoGroupId: row.oco_group_id,
  }));
}

async function loadFills(db: Kysely<DB>, accountId: string, symbol: string): Promise<ChartOverlay["fills"]> {
  const rows = await db.selectFrom("fills as f")
    .innerJoin("orders as o", "o.id", "f.order_id")
    .select(["f.bar_ts", "o.side", sql<number>`sum(f.qty)::integer`.as("quantity"),
      sql<number>`round(sum(f.qty * f.price)::numeric / sum(f.qty))::bigint`.as("avg_price")])
    .where("o.account_id", "=", accountId).where("o.symbol", "=", symbol)
    .groupBy(["f.bar_ts", "o.side"]).orderBy("f.bar_ts", "asc").execute();
  return rows.map((row) => ({
    barTs: row.bar_ts.toISOString(), side: row.side as ChartOverlay["fills"][number]["side"],
    quantity: row.quantity, avgPrice: row.avg_price,
  }));
}

async function loadEvents(db: Kysely<DB>, symbol: string, now: Date): Promise<ChartOverlay["events"]> {
  const events = await listCalendarEvents(db, {
    range: { from: shiftedDate(now, -YEARS_BACK), to: shiftedDate(now, YEARS_FORWARD) }, symbols: [symbol],
  });
  return events.filter((event) => event.kind !== "holiday").map((event) => ({ date: event.date, kind: event.kind, title: event.title }));
}

async function loadDerivativesPositionAndLiquidation(
  deps: OverlayDeps, input: { readonly accountId: string; readonly symbol: string; readonly now: Date },
): Promise<{ position: ChartOverlay["position"]; liquidationPrice: number | null }> {
  const { accountId, symbol, now } = input;
  const tradingDate = tradingDateOf(now);
  const symbols = await listOpenFuturesSymbols(deps.db, accountId);
  const marks = await readFuturesMarks(deps, { symbols, tradingDate });
  const [state, rules] = await Promise.all([
    readFuturesAccountState(deps.db, { accountId, marks }), loadRuleSet(deps.db, tradingDate),
  ]);
  const position = state.positions.find((candidate) => candidate.symbol === symbol && candidate.netQuantity !== 0);
  if (position === undefined) return { position: null, liquidationPrice: null };
  const mark = position.markPrice ?? position.lastSettlePrice ?? position.avgPrice;
  const tick = tickSizeAt(mark, rules.futures.tickSizes);
  return {
    position: { quantity: position.netQuantity, avgPrice: position.avgPrice },
    liquidationPrice: estimateLiquidationPrice({ account: state, rules: rules.futures, symbol, tick }),
  };
}

async function loadChartOverlay(
  deps: OverlayDeps, input: { readonly account: LockedAccount; readonly symbol: string; readonly now: Date },
): Promise<ChartOverlay> {
  const { account, symbol, now } = input;
  const [pendingOrders, conditionalOrders, fills, events, positionData] = await Promise.all([
    loadPendingOrders(deps.db, account, symbol), loadConditionalOrders(deps.db, account.id, symbol),
    loadFills(deps.db, account.id, symbol), loadEvents(deps.db, symbol, now),
    account.kind === "derivatives"
      ? loadDerivativesPositionAndLiquidation(deps, { accountId: account.id, symbol, now })
      : loadBasePosition(deps.db, account.id, symbol).then((position) => ({ position, liquidationPrice: null })),
  ]);
  return chartOverlaySchema.parse({ accountId: account.id, position: positionData.position, pendingOrders, conditionalOrders, fills, events, liquidationPrice: positionData.liquidationPrice });
}

export function registerChartOverlayRoute(app: FastifyInstance, deps: OverlayDeps & { readonly marketClock: () => Date }): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get("/accounts/:accountId/chart-overlay", {
    preValidation: requireVerifiedUser,
    schema: { params: accountParamsSchema, querystring: overlayQuerySchema, response: { [HTTP_OK]: chartOverlaySchema, [HTTP_NOT_FOUND]: problemSchema } },
  }, async (request) => {
    const account = await requireOwnedAccount(deps.db, request.params.accountId, request.auth!.userId);
    const now = deps.marketClock();
    const { symbol } = request.query;
    const resolved = await resolveFuturesAlias(deps.db, { symbol, tradingDate: tradingDateOf(now) });
    if (!resolved) throw new InstrumentNotFound(symbol);
    return loadChartOverlay(deps, { account, symbol: resolved.contract, now });
  });
}
