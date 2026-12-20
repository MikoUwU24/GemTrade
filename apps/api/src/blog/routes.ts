import {
  BLOG_CATEGORIES,
  BLOG_KINDS,
  BLOG_LIST_MAX,
  SYMBOL_MAX_LENGTH,
  blogListResponseSchema,
  blogPostPublicSchema,
  blogSlugSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { ProblemError } from "../problem.js";
import {
  encodeBlogCursor,
  parseBlogCursor,
  findImage,
  findPublishedPost,
  popularPostRows,
  publishedPostRows,
  toPostSummary,
  toPublicPost,
} from "./queries.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const DEFAULT_LIMIT = 20;
const CURSOR_MAX = 200;
const PUBLIC_CACHE = "public, max-age=60";
const IMAGE_CACHE = "public, max-age=31536000, immutable";

export interface BlogRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

const listQuerySchema = z.object({
  category: z.enum(BLOG_CATEGORIES).optional(),
  symbol: z.string().trim().toUpperCase().min(1).max(SYMBOL_MAX_LENGTH).optional(),
  kind: z.enum(BLOG_KINDS).default("official"),
  /** `popular` is for community posts and returns a single page (BR-209). */
  sort: z.enum(["new", "popular"]).default("new"),
  /** Public id of a community author. */
  author: z.uuid().optional(),
  cursor: z.string().max(CURSOR_MAX).optional(),
  limit: z.coerce.number().int().min(1).max(BLOG_LIST_MAX).default(DEFAULT_LIMIT),
});


/** F-30 public blog: published posts only, evaluated at read time (R5, BR-156); images (BR-157). */
export const blogRoutes: FastifyPluginAsyncZod<BlogRoutesOptions> = async (app, { db, clock }) => {
  app.get(
    "/blog/posts",
    { schema: { querystring: listQuerySchema, response: { [HTTP_OK]: blogListResponseSchema, [HTTP_BAD_REQUEST]: problemSchema } } },
    async (request, reply) => {
      const { category, symbol, kind, sort, author, limit } = request.query;
      if (sort === "popular" && kind === "community" && author === undefined) {
        const popular = await popularPostRows(db, { category, symbol, limit, now: clock() });
        return reply.header("Cache-Control", PUBLIC_CACHE).send({ items: popular.map(toPostSummary), nextCursor: null });
      }
      const rows = await publishedPostRows(db, { category, symbol, kind, authorPublicId: author, cursor: parseBlogCursor(request.query.cursor), limit: limit + 1, now: clock() });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor = rows.length > limit && last !== undefined ? encodeBlogCursor({ at: last.sort_key, id: last.id }) : null;
      return reply.header("Cache-Control", PUBLIC_CACHE).send({ items: page.map(toPostSummary), nextCursor });
    },
  );

  app.get(
    "/blog/posts/:slug",
    { schema: { params: z.object({ slug: blogSlugSchema }), response: { [HTTP_OK]: blogPostPublicSchema, [HTTP_NOT_FOUND]: problemSchema } } },
    async (request, reply) => {
      const row = await findPublishedPost(db, request.params.slug, clock());
      if (row === undefined) {
        throw new ProblemError(HTTP_NOT_FOUND, "BLOG_POST_NOT_FOUND", `No published post ${request.params.slug}.`);
      }
      return reply.header("Cache-Control", PUBLIC_CACHE).send(toPublicPost(row));
    },
  );

  app.get(
    "/blog/images/:id",
    // No response schema: the body is raw image bytes, and errors are problem+json from the root handler.
    { schema: { params: z.object({ id: z.uuid() }) } },
    async (request, reply) => {
      const image = await findImage(db, request.params.id);
      if (image === undefined) {
        throw new ProblemError(HTTP_NOT_FOUND, "BLOG_IMAGE_NOT_FOUND", `No blog image ${request.params.id}.`);
      }
      return reply
        .header("Cache-Control", IMAGE_CACHE)
        .header("X-Content-Type-Options", "nosniff")
        .type(image.mime)
        .send(image.bytes);
    },
  );
};
