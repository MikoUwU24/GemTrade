import {
  newsAliasesQuerySchema,
  newsAliasesResponseSchema,
  newsAliasSchema,
  newsAliasUpdateSchema,
  newsSourceSchema,
  newsSourcesResponseSchema,
  newsSourceUpdateSchema,
  problemSchema,
  type NewsAlias,
  type NewsLanguage,
  type NewsRegion,
  type NewsSource,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely, Selectable } from "kysely";
import { z } from "zod";

import { requireAdmin } from "../auth/session.js";
import { ProblemError } from "../problem.js";

const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_NOT_FOUND = 404;
const PROBLEMS = { 401: problemSchema, 403: problemSchema, [HTTP_NOT_FOUND]: problemSchema };

export interface AdminNewsRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

function toSource(row: Selectable<DB["news_sources"]>): NewsSource {
  return {
    id: row.id,
    name: row.name,
    region: row.region as NewsRegion,
    feedUrl: row.feed_url,
    language: row.language as NewsLanguage,
    enabled: row.enabled,
    consecutiveFailures: row.consecutive_failures,
    lastFetchedAt: row.last_fetched_at === null ? null : new Date(row.last_fetched_at).toISOString(),
    lastError: row.last_error,
  };
}

async function setSourceEnabled(
  db: Kysely<DB>,
  input: { readonly id: string; readonly enabled: boolean; readonly now: Date },
): Promise<NewsSource> {
  const row = await db
    .updateTable("news_sources")
    .set({ enabled: input.enabled, updated_at: input.now })
    .where("id", "=", input.id)
    .returningAll()
    .executeTakeFirst();
  if (row === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "NEWS_SOURCE_NOT_FOUND", `No news source ${input.id}; list them with GET /admin/news/sources.`);
  }
  return toSource(row);
}

/** Idempotent: a second removal keeps the first removal time. */
async function removeTag(
  db: Kysely<DB>,
  input: { readonly newsId: number; readonly symbol: string; readonly now: Date },
): Promise<void> {
  const row = await db
    .updateTable("news_item_symbols")
    .set((eb) => ({ removed_at: eb.fn.coalesce("removed_at", eb.val(input.now)) }))
    .where("news_id", "=", input.newsId)
    .where("symbol", "=", input.symbol)
    .returning("news_id")
    .executeTakeFirst();
  if (row === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "NEWS_TAG_NOT_FOUND", `News ${String(input.newsId)} has no tag ${input.symbol}.`);
  }
}

async function setAliasEnabled(db: Kysely<DB>, { symbol, alias, enabled }: NewsAlias): Promise<NewsAlias> {
  const row = await db
    .updateTable("news_symbol_aliases")
    .set({ enabled })
    .where("symbol", "=", symbol)
    .where("alias", "=", alias)
    .returning(["symbol", "alias", "enabled"])
    .executeTakeFirst();
  if (row === undefined) {
    throw new ProblemError(
      HTTP_NOT_FOUND,
      "NEWS_ALIAS_NOT_FOUND",
      `${symbol} has no alias ${alias}; list them with GET /admin/news/aliases?symbol=${symbol}.`,
    );
  }
  return row;
}

type AdminNewsApp = Parameters<FastifyPluginAsyncZod<AdminNewsRoutesOptions>>[0];

/** BR-161: names the news job generated for a symbol; an alias turned off stays off. */
function registerAliasRoutes(app: AdminNewsApp, db: Kysely<DB>): void {
  app.get(
    "/admin/news/aliases",
    {
      schema: {
        querystring: newsAliasesQuerySchema,
        response: { [HTTP_OK]: newsAliasesResponseSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const aliases = await db
        .selectFrom("news_symbol_aliases")
        .select(["symbol", "alias", "enabled"])
        .where("symbol", "=", request.query.symbol)
        .orderBy("alias")
        .execute();
      return { aliases };
    },
  );

  app.patch(
    "/admin/news/aliases/:symbol/:alias",
    {
      schema: {
        params: z.object({ symbol: z.string().trim().toUpperCase().min(1), alias: z.string().min(1) }),
        body: newsAliasUpdateSchema,
        response: { [HTTP_OK]: newsAliasSchema, ...PROBLEMS },
      },
    },
    async (request) => setAliasEnabled(db, { ...request.params, enabled: request.body.enabled }),
  );
}

/** F-29 admin: toggle sources (BR-150) remove a wrong tag (BR-153), toggle aliases (BR-161). */
export const adminNewsRoutes: FastifyPluginAsyncZod<AdminNewsRoutesOptions> = async (app, { db, clock }) => {
  app.addHook("preValidation", requireAdmin);
  registerAliasRoutes(app, db);

  app.get(
    "/admin/news/sources",
    { schema: { response: { [HTTP_OK]: newsSourcesResponseSchema, ...PROBLEMS } } },
    async () => {
      const rows = await db.selectFrom("news_sources").selectAll().orderBy("region").orderBy("id").execute();
      return { sources: rows.map(toSource) };
    },
  );

  app.patch(
    "/admin/news/sources/:id",
    {
      schema: {
        params: z.object({ id: z.string().min(1) }),
        body: newsSourceUpdateSchema,
        response: { [HTTP_OK]: newsSourceSchema, ...PROBLEMS },
      },
    },
    async (request) => setSourceEnabled(db, { id: request.params.id, enabled: request.body.enabled, now: clock() }),
  );

  app.delete(
    "/admin/news/:id/symbols/:symbol",
    {
      schema: {
        params: z.object({ id: z.string().regex(/^\d{1,15}$/), symbol: z.string().trim().toUpperCase().min(1) }),
        response: { [HTTP_NO_CONTENT]: z.null(), ...PROBLEMS },
      },
    },
    async (request, reply) => {
      await removeTag(db, { newsId: Number(request.params.id), symbol: request.params.symbol, now: clock() });
      return reply.status(HTTP_NO_CONTENT).send(null);
    },
  );
};
