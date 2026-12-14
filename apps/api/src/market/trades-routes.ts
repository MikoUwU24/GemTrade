import { SYMBOL_MAX_LENGTH, TIME_SALES_MAX_ROWS, problemSchema, timeSalesResponseSchema, timeSalesRowSchema, type TimeSalesRow } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import type { WarnLogger } from "./foreign-queries.js";
import { vnTradingDate } from "./quotes.js";

const HTTP_OK = 200;
const TUPLE_LENGTH = 4;

export interface TradesRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

function tradesKey(symbol: string, date: string): string {
  return `trades:${symbol}:${date}`;
}

/** Processor entries are compact JSON tuples `[ts, px, vol, side]`; anything else is skipped with a warning. */
function parseEntry(raw: string, context: { readonly key: string; readonly log: WarnLogger }): TimeSalesRow | null {
  try {
    const tuple: unknown = JSON.parse(raw);
    if (Array.isArray(tuple) && tuple.length === TUPLE_LENGTH) {
      const [ts, price, volume, side] = tuple as unknown[];
      const parsed = timeSalesRowSchema.safeParse({ ts, price, volume, side });
      if (parsed.success) return parsed.data;
    }
  } catch (error) {
    context.log.warn({ err: error, key: context.key }, "corrupt time and sales entry in Valkey; skipped");
    return null;
  }
  context.log.warn({ key: context.key }, "invalid time and sales entry in Valkey; skipped");
  return null;
}

async function latestTradingDay(db: Kysely<DB>, input: { readonly onOrBefore: string; readonly before?: string }): Promise<string | null> {
  let query = db
    .selectFrom("trading_calendar")
    .select((eb) => eb.fn.max("date").as("date"))
    .where("market", "=", "vn")
    .where("is_trading_day", "=", true)
    .where("date", "<=", input.onOrBefore);
  if (input.before !== undefined) query = query.where("date", "<", input.before);
  const row = await query.executeTakeFirst();
  return row?.date ?? null;
}

/** BR-127: current = today's list if it exists, else the latest trading day; previous = the trading day before. */
async function sessionDate(
  options: TradesRoutesOptions,
  input: { readonly symbol: string; readonly session: "current" | "previous" },
): Promise<{ readonly date: string; readonly known: boolean }> {
  const today = vnTradingDate(options.clock());
  const hasToday = (await options.redis.exists(tradesKey(input.symbol, today))) === 1;
  const current = hasToday ? today : ((await latestTradingDay(options.db, { onOrBefore: today })) ?? today);
  if (input.session === "current") return { date: current, known: true };
  const previous = await latestTradingDay(options.db, { onOrBefore: current, before: current });
  // No earlier trading day in the calendar: answer empty rather than replaying the current session as "previous".
  return previous === null ? { date: current, known: false } : { date: previous, known: true };
}

/** F-23 time and sales (R7, BR-126, BR-127): newest first, at most 500 rows, empty rather than 404. */
export const tradesRoutes: FastifyPluginAsyncZod<TradesRoutesOptions> = async (app, options) => {
  app.get(
    "/market/trades/:symbol",
    {
      schema: {
        params: z.object({ symbol: z.string().trim().toUpperCase().min(1).max(SYMBOL_MAX_LENGTH) }),
        querystring: z.object({ session: z.enum(["current", "previous"]).default("current") }),
        response: { [HTTP_OK]: timeSalesResponseSchema, 400: problemSchema },
      },
    },
    async (request, reply) => {
      const { symbol } = request.params;
      const { session } = request.query;
      const { date, known } = await sessionDate(options, { symbol, session });
      const key = tradesKey(symbol, date);
      const entries = known ? await options.redis.lrange(key, 0, TIME_SALES_MAX_ROWS - 1) : [];
      const rows = entries.map((raw) => parseEntry(raw, { key, log: request.log })).filter((row) => row !== null);
      return reply.header("Cache-Control", "no-store").send({ symbol, session, date, rows });
    },
  );
};
