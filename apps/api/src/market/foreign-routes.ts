import {
  FOREIGN_LATEST_MAX_SYMBOLS,
  SYMBOL_MAX_LENGTH,
  foreignHistoryResponseSchema,
  foreignLatestResponseSchema,
  foreignTopResponseSchema,
  problemSchema,
  type ForeignFlow,
  type ForeignTopResponse,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { ProblemError } from "../problem.js";
import {
  filterVnSymbols,
  isFromVnDay,
  latestDailyFlows,
  listForeignDays,
  listedStockSymbols,
  rankByNetValue,
  readForeignHashes,
  type WarnLogger,
} from "./foreign-queries.js";
import { assertVnInstrument, findInstrumentMarket } from "./guards.js";
import { vnTradingDate } from "./quotes.js";
import { TtlCache } from "./ttl-cache.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNPROCESSABLE = 422;
const DAYS_DEFAULT = 30;
const DAYS_MAX = 120;
const TOP_DEFAULT = 10;
const TOP_MAX = 50;
const TOP_CACHE_MS = 15_000;
const SYMBOL_LIST_CACHE_MS = 300_000;
const INTRADAY_CACHE = "no-store";
const DAILY_CACHE = "public, max-age=300";
const PROBLEMS = { [HTTP_BAD_REQUEST]: problemSchema };
// Generous bound on the raw list so the 100-symbol rule, not the parser, answers an oversized one.
const SYMBOLS_PARAM_MAX = 10_000;

export interface ForeignRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

const symbolSchema = z.string().trim().toUpperCase().min(1).max(SYMBOL_MAX_LENGTH);

function parseSymbols(raw: string): string[] {
  const symbols = [...new Set(raw.split(",").map((symbol) => symbol.trim().toUpperCase()).filter((symbol) => symbol !== ""))];
  if (symbols.length > FOREIGN_LATEST_MAX_SYMBOLS) {
    throw new ProblemError(
      HTTP_BAD_REQUEST,
      "FOREIGN_TOO_MANY_SYMBOLS",
      `At most ${String(FOREIGN_LATEST_MAX_SYMBOLS)} symbols per request; split the list.`,
    );
  }
  return symbols;
}

function createTopRanking(options: ForeignRoutesOptions, log: WarnLogger) {
  const symbols = new TtlCache({ ttlMs: SYMBOL_LIST_CACHE_MS, clock: options.clock, load: async () => listedStockSymbols(options.db) });
  const snapshots = new TtlCache({
    ttlMs: TOP_CACHE_MS,
    clock: options.clock,
    load: async () => [...(await readForeignHashes(options.redis, await symbols.read(), log)).values()],
  });
  return async (limit: number): Promise<ForeignTopResponse> => {
    const now = options.clock();
    const today = (await snapshots.read()).filter((flow) => isFromVnDay(flow, now));
    if (today.length > 0) return { asOf: vnTradingDate(now), source: "intraday", ...rankByNetValue(today, limit) };
    const daily = await latestDailyFlows(options.db);
    return { asOf: daily.date, source: "daily", ...rankByNetValue(daily.flows, limit) };
  };
}

/** F-23 foreign flows over REST (R6): latest snapshots, per-symbol history and the top net ranking. */
export const foreignRoutes: FastifyPluginAsyncZod<ForeignRoutesOptions> = async (app, options) => {
  const { db, redis, clock } = options;
  const top = createTopRanking(options, app.log);

  app.get(
    "/market/foreign/latest",
    { schema: { querystring: z.object({ symbols: z.string().max(SYMBOLS_PARAM_MAX) }), response: { [HTTP_OK]: foreignLatestResponseSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const symbols = await filterVnSymbols(db, parseSymbols(request.query.symbols));
      const flows = await readForeignHashes(redis, symbols, request.log);
      // Keys outlive the session (4-day TTL); an earlier day's snapshot must not pass for today's net.
      const now = clock();
      const today = [...flows.values()].filter((flow) => isFromVnDay(flow, now));
      return reply.header("Cache-Control", INTRADAY_CACHE).send({ items: today });
    },
  );

  app.get(
    "/market/foreign/top",
    { schema: { querystring: z.object({ limit: z.coerce.number().int().min(1).max(TOP_MAX).default(TOP_DEFAULT) }), response: { [HTTP_OK]: foreignTopResponseSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const ranking = await top(request.query.limit);
      return reply.header("Cache-Control", ranking.source === "intraday" ? INTRADAY_CACHE : DAILY_CACHE).send(ranking);
    },
  );

  app.get(
    "/market/foreign/:symbol",
    {
      schema: {
        params: z.object({ symbol: symbolSchema }),
        querystring: z.object({ days: z.coerce.number().int().min(1).max(DAYS_MAX).default(DAYS_DEFAULT) }),
        response: { [HTTP_OK]: foreignHistoryResponseSchema, [HTTP_UNPROCESSABLE]: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { symbol } = request.params;
      const instrument = await findInstrumentMarket(db, symbol);
      if (instrument === undefined) {
        return reply.header("Cache-Control", DAILY_CACHE).send({ symbol, intraday: null, days: [] });
      }
      assertVnInstrument(instrument);
      const snapshot: ForeignFlow | undefined = (await readForeignHashes(redis, [symbol], request.log)).get(symbol);
      const intraday = snapshot !== undefined && isFromVnDay(snapshot, clock()) ? snapshot : null;
      const days = await listForeignDays(db, symbol, request.query.days);
      return reply.header("Cache-Control", intraday === null ? DAILY_CACHE : INTRADAY_CACHE).send({ symbol, intraday, days });
    },
  );
};
