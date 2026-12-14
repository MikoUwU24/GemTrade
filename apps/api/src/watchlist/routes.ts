import {
  problemSchema,
  watchlistSchema,
  watchlistWriteSchema,
  type Watchlist,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { parseIfMatch } from "../http/if-match.js";
import { type FreshnessLogger, readSymbolFreshness } from "../market/freshness.js";
import { ProblemError, VersionConflictError } from "../problem.js";
import {
  createWatchlist,
  deleteWatchlist,
  findWatchlist,
  listWatchlists,
  replaceWatchlist,
  type WatchlistOutcome,
} from "./queries.js";
import { announceUserEvent } from "./publish.js";

export interface WatchlistRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

const HTTP = {
  badRequest: 400,
  created: 201,
  noContent: 204,
  notFound: 404,
  unprocessable: 422,
  preconditionRequired: 428,
} as const;


const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};
const idParamsSchema = z.object({ id: z.uuid() });

function notFound(id: string): ProblemError {
  return new ProblemError(HTTP.notFound, "NOT_FOUND", `No watchlist ${id} for this account.`);
}

/** Turns the expected failures of a write into problem responses; returns the saved list otherwise. */
function savedWatchlistOf(outcome: WatchlistOutcome, id: string): Watchlist {
  switch (outcome.kind) {
    case "ok":
      return outcome.watchlist;
    case "not_found":
      throw notFound(id);
    case "conflict":
      throw new VersionConflictError(outcome.currentVersion);
    case "unknown_symbols":
      throw new ProblemError(
        HTTP.unprocessable,
        "UNKNOWN_SYMBOL",
        `Unknown symbols: ${outcome.symbols.join(", ")}. Search /api/v1/instruments for valid symbols.`,
      );
    case "limit":
      throw new ProblemError(
        HTTP.unprocessable,
        "WATCHLIST_LIMIT",
        "An account holds at most 10 watchlists; delete one first.",
      );
  }
}

function sendWatchlist(reply: FastifyReply, watchlist: Watchlist): FastifyReply {
  return reply.header("ETag", `"${watchlist.version}"`);
}

function ifMatchOf(request: FastifyRequest): number {
  return parseIfMatch(request.headers["if-match"]);
}

async function attachWatchlistFreshness(
  redis: Redis,
  watchlists: readonly Watchlist[],
  log: FreshnessLogger,
): Promise<Watchlist[]> {
  const symbols = watchlists.flatMap((list) => list.items.map((item) => item.symbol));
  const freshnessBySymbol = await readSymbolFreshness(redis, symbols, log);
  if (freshnessBySymbol.size === 0) return [...watchlists];
  return watchlists.map((list) => ({
    ...list,
    items: list.items.map((item) => {
      const freshness = freshnessBySymbol.get(item.symbol);
      return freshness === undefined ? item : { ...item, freshness };
    }),
  }));
}

type WatchlistApp = Parameters<FastifyPluginAsyncZod<WatchlistRoutesOptions>>[0];

function registerReadRoutes(app: WatchlistApp, { db, redis }: WatchlistRoutesOptions): void {
  app.get(
    "/watchlists",
    {
      schema: {
        summary: "The caller's watchlists, oldest first",
        response: { 200: z.object({ watchlists: z.array(watchlistSchema) }), ...PROBLEMS },
      },
    },
    async (request) => {
      const watchlists = await listWatchlists(db, requireAuth(request).userId);
      return { watchlists: await attachWatchlistFreshness(redis, watchlists, request.log) };
    },
  );

  app.get(
    "/watchlists/:id",
    {
      schema: {
        summary: "One watchlist; the ETag header carries its version",
        params: idParamsSchema,
        response: { 200: watchlistSchema, 404: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const watchlist = await findWatchlist(db, { userId: requireAuth(request).userId, id: request.params.id });
      if (watchlist === undefined) throw notFound(request.params.id);
      const [enriched] = await attachWatchlistFreshness(redis, [watchlist], request.log);
      return sendWatchlist(reply, enriched!).send(enriched!);
    },
  );
}

function registerCreateRoute(app: WatchlistApp, { db, redis, clock }: WatchlistRoutesOptions): void {
  app.post(
    "/watchlists",
    {
      schema: {
        summary: "Create a watchlist (version 1); at most 10 per account",
        body: watchlistWriteSchema,
        response: { 201: watchlistSchema, 422: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const outcome = await createWatchlist(db, { userId, write: request.body, now: clock() });
      const watchlist = savedWatchlistOf(outcome, "new");
      await announceUserEvent(redis, request, { evt: "watchlist_changed", id: watchlist.id, version: watchlist.version });
      const [enriched] = await attachWatchlistFreshness(redis, [watchlist], request.log);
      return sendWatchlist(reply, enriched!).code(HTTP.created).send(enriched!);
    },
  );
}

function registerReplaceRoute(app: WatchlistApp, { db, redis, clock }: WatchlistRoutesOptions): void {
  app.put(
    "/watchlists/:id",
    {
      schema: {
        summary: "Replace name and symbols; needs If-Match with the last-read version",
        params: idParamsSchema,
        body: watchlistWriteSchema,
        response: { 200: watchlistSchema, 404: problemSchema, 412: problemSchema, 422: problemSchema, 428: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const { id } = request.params;
      const version = ifMatchOf(request);
      const outcome = await replaceWatchlist(db, { userId, id, version, write: request.body, now: clock() });
      const watchlist = savedWatchlistOf(outcome, id);
      await announceUserEvent(redis, request, { evt: "watchlist_changed", id, version: watchlist.version });
      const [enriched] = await attachWatchlistFreshness(redis, [watchlist], request.log);
      return sendWatchlist(reply, enriched!).send(enriched!);
    },
  );
}

function registerDeleteRoute(app: WatchlistApp, { db, redis }: WatchlistRoutesOptions): void {
  app.delete(
    "/watchlists/:id",
    {
      schema: {
        summary: "Delete a watchlist; needs If-Match with the last-read version",
        params: idParamsSchema,
        response: { 204: z.undefined(), 404: problemSchema, 412: problemSchema, 428: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const outcome = await deleteWatchlist(db, { userId: requireAuth(request).userId, id, version: ifMatchOf(request) });
      if (outcome.kind === "not_found") throw notFound(id);
      if (outcome.kind === "conflict") throw new VersionConflictError(outcome.currentVersion);
      await announceUserEvent(redis, request, { evt: "watchlist_changed", id, version: outcome.version });
      return reply.code(HTTP.noContent).send();
    },
  );
}

export const watchlistRoutes: FastifyPluginAsyncZod<WatchlistRoutesOptions> = async (app, options) => {
  // preValidation, so a guest gets 401/403 before body or param validation can answer 400.
  app.addHook("preValidation", requireVerifiedUser);
  registerReadRoutes(app, options);
  registerCreateRoute(app, options);
  registerReplaceRoute(app, options);
  registerDeleteRoute(app, options);
};
