import {
  newsListQuerySchema,
  newsListResponseSchema,
  newsRegionsResponseSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";

import { requireAuth } from "../auth/session.js";
import { listWatchlistSymbols } from "../calendar/queries.js";
import { ProblemError } from "../problem.js";
import { decodeNewsCursor, listActiveRegions, listNews, type NewsCursor } from "./queries.js";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_UNPROCESSABLE = 422;
const PUBLIC_CACHE = "public, max-age=60";
const PRIVATE_CACHE = "private, no-store";

export interface NewsRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

function parseCursor(raw: string | undefined): NewsCursor | null {
  if (raw === undefined) return null;
  const cursor = decodeNewsCursor(raw);
  if (cursor === null) {
    throw new ProblemError(
      HTTP_UNPROCESSABLE,
      "NEWS_CURSOR_INVALID",
      "The cursor was not issued by this API; start again without `cursor`.",
    );
  }
  return cursor;
}

/** Symbol and watchlist filters combine as an intersection; null means "no symbol filter". */
async function symbolFilter(
  db: Kysely<DB>,
  input: { readonly symbol?: string; readonly watchlist: boolean; readonly request: Pick<FastifyRequest, "auth"> },
): Promise<readonly string[] | null> {
  if (!input.watchlist) return input.symbol === undefined ? null : [input.symbol];
  const { userId } = requireAuth(input.request);
  const watched = await listWatchlistSymbols(db, userId);
  return input.symbol === undefined ? watched : watched.filter((symbol) => symbol === input.symbol);
}

/** F-29: public news list and the region tabs (BR-164). */
export const newsRoutes: FastifyPluginAsyncZod<NewsRoutesOptions> = async (app, options) => {
  app.get(
    "/news",
    {
      schema: {
        querystring: newsListQuerySchema,
        response: {
          [HTTP_OK]: newsListResponseSchema,
          [HTTP_UNAUTHORIZED]: problemSchema,
          [HTTP_UNPROCESSABLE]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      const { region, source, symbol, watchlist, cursor, limit } = request.query;
      const byWatchlist = watchlist === "true";
      const symbols = await symbolFilter(options.db, { symbol, watchlist: byWatchlist, request });
      const page = await listNews(options.db, {
        region,
        source,
        symbols,
        cursor: parseCursor(cursor),
        limit,
      });
      void reply.header("Cache-Control", byWatchlist ? PRIVATE_CACHE : PUBLIC_CACHE);
      return page;
    },
  );

  app.get(
    "/news/regions",
    { schema: { response: { [HTTP_OK]: newsRegionsResponseSchema } } },
    async (_request, reply) => {
      void reply.header("Cache-Control", PUBLIC_CACHE);
      return { regions: await listActiveRegions(options.db, options.clock()) };
    },
  );
};
