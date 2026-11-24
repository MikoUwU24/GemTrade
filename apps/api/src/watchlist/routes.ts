import {
  problemSchema,
  watchlistSchema,
  watchlistWriteSchema,
  type UserEvent,
  type Watchlist,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { ProblemError, VersionConflictError } from "../problem.js";
import {
  createWatchlist,
  deleteWatchlist,
  findWatchlist,
  listWatchlists,
  replaceWatchlist,
  type WatchlistOutcome,
} from "./queries.js";
import { publishUserEvent } from "./publish.js";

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

const PUBLISH_TIMEOUT_MS = 1000;
const IF_MATCH_PATTERN = /^"?(\d+)"?$/;

const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};
const idParamsSchema = z.object({ id: z.uuid() });

function parseIfMatch(header: string | undefined): number {
  if (header === undefined) {
    throw new ProblemError(
      HTTP.preconditionRequired,
      "PRECONDITION_REQUIRED",
      'Send the version you last read in an If-Match header, e.g. If-Match: "3".',
    );
  }
  const match = IF_MATCH_PATTERN.exec(header.trim());
  const version = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new ProblemError(HTTP.badRequest, "VALIDATION_FAILED", 'If-Match must be a watchlist version such as "3" or 3.');
  }
  return version;
}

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

// The change is already committed, so a Valkey outage must not fail the request (ADR-12).
async function announceChange(redis: Redis, request: FastifyRequest, event: UserEvent): Promise<void> {
  const { userId } = requireAuth(request);
  try {
    // ioredis queues commands while disconnected; without a cap the response would hang.
    await withTimeout(publishUserEvent(redis, userId, event), PUBLISH_TIMEOUT_MS);
  } catch (error) {
    request.log.warn({ err: error, userId, event }, "user event publish failed; clients will not see the change live");
  }
}

async function withTimeout<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${milliseconds} ms`)), milliseconds);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

function sendWatchlist(reply: FastifyReply, watchlist: Watchlist): FastifyReply {
  return reply.header("ETag", `"${watchlist.version}"`);
}

function ifMatchOf(request: FastifyRequest): number {
  return parseIfMatch(request.headers["if-match"]);
}

type WatchlistApp = Parameters<FastifyPluginAsyncZod<WatchlistRoutesOptions>>[0];

function registerReadRoutes(app: WatchlistApp, { db }: WatchlistRoutesOptions): void {
  app.get(
    "/watchlists",
    {
      schema: {
        summary: "The caller's watchlists, oldest first",
        response: { 200: z.object({ watchlists: z.array(watchlistSchema) }), ...PROBLEMS },
      },
    },
    async (request) => ({ watchlists: await listWatchlists(db, requireAuth(request).userId) }),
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
      return sendWatchlist(reply, watchlist).send(watchlist);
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
      await announceChange(redis, request, { evt: "watchlist_changed", id: watchlist.id, version: watchlist.version });
      return sendWatchlist(reply, watchlist).code(HTTP.created).send(watchlist);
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
      await announceChange(redis, request, { evt: "watchlist_changed", id, version: watchlist.version });
      return sendWatchlist(reply, watchlist).send(watchlist);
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
      await announceChange(redis, request, { evt: "watchlist_changed", id, version: outcome.version });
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
