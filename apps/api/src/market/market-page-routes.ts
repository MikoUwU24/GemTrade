import {
  INTERNATIONAL_MARKET_IDS,
  type InternationalMarket,
  MARKET_BOARD_PAGE_SIZE,
  MARKET_TIME_ZONE,
  type MarketBoardQuery,
  marketBoardQuerySchema,
  type MarketBoardResponse,
  marketBoardResponseSchema,
  type MarketOverviewResponse,
  marketOverviewResponseSchema,
  type MarketPageRow,
  problemSchema,
  SYMBOL_MAX_LENGTH,
  symbolOverviewResponseSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { breadth, type RuleSet, sectorHeatmap, topMovers, tradingDateOf } from "@gemtrade/trading-core";
import type { FastifyBaseLogger } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { ProblemError } from "../problem.js";
import { RulesCache } from "../trading/rules-cache.js";
import {
  type BasketSnapshot,
  basketSnapshotSchema,
  loadBasketSnapshot,
  loadBasketVersion,
  type MarketMoment,
} from "./basket-snapshot.js";
import { readMarketStatus, readSymbolFreshness } from "./freshness.js";
import { loadSymbolOverview } from "./symbol-overview.js";
import { readThrough } from "./valkey-read-through.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const SNAPSHOT_TTL_SECONDS = 900;
const MOVERS_COUNT = 10;
const PAGE_CACHE = "public, max-age=30";
const PROBLEMS = { 400: problemSchema, 404: problemSchema };

export interface MarketPageRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly marketClock: () => Date;
}

interface MarketPageDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly rules: RulesCache;
  readonly log: FastifyBaseLogger;
}

function parseMarket(raw: string): InternationalMarket {
  const market = INTERNATIONAL_MARKET_IDS.find((candidate) => candidate === raw);
  if (market === undefined) {
    throw new ProblemError(
      HTTP_NOT_FOUND,
      "MARKET_NOT_FOUND",
      `No market page for ${raw}; use one of ${INTERNATIONAL_MARKET_IDS.join(", ")}.`,
    );
  }
  return market;
}

/** The basket figures, from Valkey while the latest daily and 15-minute bars have not changed (H8). */
async function readSnapshot(
  deps: MarketPageDeps,
  moment: MarketMoment,
): Promise<{ readonly snapshot: BasketSnapshot; readonly rules: RuleSet }> {
  const { market, now } = moment;
  const [version, rules] = await Promise.all([
    loadBasketVersion(deps.db, moment),
    deps.rules.forDate(tradingDateOf(now, MARKET_TIME_ZONE[market])),
  ]);
  const snapshot = await readThrough(deps, {
    key: version.cacheKey,
    ttlSeconds: SNAPSHOT_TTL_SECONDS,
    schema: basketSnapshotSchema,
    load: () => loadBasketSnapshot(deps.db, { version, now, rules }),
  });
  return { snapshot, rules };
}

/** Freshness moves between bars (a symbol can turn `lost`), so it is read live and never cached. */
async function withFreshness(deps: MarketPageDeps, rows: readonly MarketPageRow[]): Promise<MarketPageRow[]> {
  const freshness = await readSymbolFreshness(deps.redis, rows.map((row) => row.symbol), deps.log);
  return rows.map((row) => ({ ...row, freshness: freshness.get(row.symbol)?.class ?? null }));
}

async function isDegraded(deps: MarketPageDeps, moment: MarketMoment): Promise<boolean> {
  try {
    return (await readMarketStatus(deps, moment)) === "degraded";
  } catch (error) {
    deps.log.warn({ err: error, market: moment.market }, "market status unavailable; page shown without the degraded banner");
    return false;
  }
}

async function buildOverview(deps: MarketPageDeps, moment: MarketMoment): Promise<MarketOverviewResponse> {
  const { market } = moment;
  const [{ snapshot, rules }, degraded] = await Promise.all([readSnapshot(deps, moment), isDegraded(deps, moment)]);
  const rows = await withFreshness(deps, snapshot.rows);
  const marketRules = market === "us" ? rules.us : rules.intl[market].rules;
  const hasPriceLimits = market !== "us" && rules.intl[market].rules.priceLimits !== null;
  return {
    market,
    sessionDate: snapshot.sessionDate,
    inSession: snapshot.inSession,
    degraded,
    index: snapshot.index,
    breadth: breadth(rows, { withLimits: hasPriceLimits }),
    movers: topMovers(rows, { minValueMinor: marketRules.topMoversMinValueMinor, count: MOVERS_COUNT }),
    heatmap: sectorHeatmap(rows),
  };
}

const SORT_VALUE: Record<MarketBoardQuery["sort"], (row: MarketPageRow) => number | string | null> = {
  symbol: (row) => row.symbol,
  changePct: (row) => row.changePct,
  volume: (row) => row.volume,
  tradedValue: (row) => row.tradedValueMinor,
};

/** Rows without the sorted figure go last in both directions; ties order by symbol. */
function sortRows(rows: readonly MarketPageRow[], query: Pick<MarketBoardQuery, "sort" | "dir">): MarketPageRow[] {
  const valueOf = SORT_VALUE[query.sort];
  const direction = query.dir === "asc" ? 1 : -1;
  return [...rows].sort((first, second) => {
    const [left, right] = [valueOf(first), valueOf(second)];
    if (left === right) return first.symbol < second.symbol ? -1 : 1;
    if (left === null) return 1;
    if (right === null) return -1;
    return left < right ? -direction : direction;
  });
}

async function buildBoard(
  deps: MarketPageDeps,
  moment: MarketMoment,
  query: MarketBoardQuery,
): Promise<MarketBoardResponse> {
  const { snapshot } = await readSnapshot(deps, moment);
  const sectors = [...new Set(snapshot.rows.flatMap((row) => row.sector ?? []))].sort();
  const matching = snapshot.rows.filter((row) => query.sector === undefined || row.sector === query.sector);
  const start = (query.page - 1) * MARKET_BOARD_PAGE_SIZE;
  const pageRows = sortRows(matching, query).slice(start, start + MARKET_BOARD_PAGE_SIZE);
  return {
    market: moment.market,
    page: query.page,
    pageCount: Math.max(1, Math.ceil(matching.length / MARKET_BOARD_PAGE_SIZE)),
    total: matching.length,
    sectors,
    rows: await withFreshness(deps, pageRows),
  };
}

type MarketPageApp = Parameters<FastifyPluginAsyncZod<MarketPageRoutesOptions>>[0];

function registerSymbolOverview(app: MarketPageApp, deps: MarketPageDeps, marketClock: () => Date): void {
  app.get(
    "/instruments/:symbol/overview",
    {
      schema: {
        params: z.object({ symbol: z.string().min(1).max(SYMBOL_MAX_LENGTH) }),
        response: { [HTTP_OK]: symbolOverviewResponseSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const now = marketClock();
      const overview = await loadSymbolOverview(deps, {
        symbol: request.params.symbol.trim().toUpperCase(),
        now,
        readBasketRows: async (market) => (await readSnapshot(deps, { market, now })).snapshot.rows,
      });
      const peers = await withFreshness(deps, overview.peers);
      void reply.header("Cache-Control", PAGE_CACHE);
      return { ...overview, peers };
    },
  );
}

/** F-22, F-31: one overview and board per international market, and the overview of any symbol. */
export const marketPageRoutes: FastifyPluginAsyncZod<MarketPageRoutesOptions> = async (app, options) => {
  const { db, redis, marketClock } = options;
  const deps: MarketPageDeps = { db, redis, rules: new RulesCache(db, undefined, marketClock), log: app.log };
  const marketParameters = z.object({ market: z.string() });

  app.get(
    "/market/:market/overview",
    { schema: { params: marketParameters, response: { [HTTP_OK]: marketOverviewResponseSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const market = parseMarket(request.params.market);
      const overview = await buildOverview(deps, { market, now: marketClock() });
      void reply.header("Cache-Control", PAGE_CACHE);
      return overview;
    },
  );

  app.get(
    "/market/:market/board",
    {
      schema: {
        params: marketParameters,
        querystring: marketBoardQuerySchema,
        response: { [HTTP_OK]: marketBoardResponseSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const market = parseMarket(request.params.market);
      const board = await buildBoard(deps, { market, now: marketClock() }, request.query);
      void reply.header("Cache-Control", PAGE_CACHE);
      return board;
    },
  );

  registerSymbolOverview(app, deps, marketClock);
};
