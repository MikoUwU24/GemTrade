import { blogSlugSchema, problemSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { findPublishedPost, publishedPostRows, toPostSummary, toPublicPost } from "../blog/queries.js";
import { renderPostHtml } from "../blog/render.js";
import { listNews } from "../news/queries.js";
import { ProblemError } from "../problem.js";
import { PUBLIC_PAGES, renderPostPage, renderPublicPage, snapshotHtml, type PublicPage } from "./page.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const PAGE_CACHE = "public, max-age=60";
const SNAPSHOT_NEWS: Readonly<Record<PublicPage, number>> = { home: 10, news: 30, market: 0, blog: 0 };
const SNAPSHOT_POSTS = 20;

export interface SeoRoutesOptions {
  readonly db: Kysely<DB>;
  /** The built web index.html (WEB_INDEX_HTML); null disables the route (dev server, tests). */
  readonly indexHtml: string | null;
  readonly appOrigin: string;
  readonly clock: () => Date;
}

function requireIndexHtml(indexHtml: string | null): string {
  if (indexHtml === null) {
    throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", "Public pages are served only when WEB_INDEX_HTML is set.");
  }
  return indexHtml;
}

/** BR-159 (S12 R1): public pages with head tags and a text snapshot, served through Caddy. */
export const seoRoutes: FastifyPluginAsyncZod<SeoRoutesOptions> = async (app, options) => {
  app.get(
    "/page/:name",
    { schema: { params: z.object({ name: z.enum(PUBLIC_PAGES) }), response: { [HTTP_OK]: z.string(), [HTTP_NOT_FOUND]: problemSchema } } },
    async (request, reply) => {
      const indexHtml = requireIndexHtml(options.indexHtml);
      const page = request.params.name;
      const limit = SNAPSHOT_NEWS[page];
      const news = limit === 0 ? [] : (await listNews(options.db, { region: "vn", symbols: null, cursor: null, limit })).items;
      const posts =
        page === "blog"
          ? (await publishedPostRows(options.db, { category: undefined, symbol: undefined, cursor: null, limit: SNAPSHOT_POSTS, now: options.clock() })).map(toPostSummary)
          : [];
      const html = renderPublicPage({ indexHtml, page, origin: options.appOrigin, snapshot: snapshotHtml({ page, news, posts }) });
      return reply.header("Cache-Control", PAGE_CACHE).type("text/html; charset=utf-8").send(html);
    },
  );

  app.get(
    "/page/blog/:slug",
    { schema: { params: z.object({ slug: blogSlugSchema }), response: { [HTTP_OK]: z.string(), [HTTP_NOT_FOUND]: problemSchema } } },
    async (request, reply) => {
      const indexHtml = requireIndexHtml(options.indexHtml);
      const row = await findPublishedPost(options.db, request.params.slug, options.clock());
      if (row === undefined) {
        throw new ProblemError(HTTP_NOT_FOUND, "BLOG_POST_NOT_FOUND", `No published post ${request.params.slug}.`);
      }
      const post = toPublicPost(row, renderPostHtml(row.body_md));
      const html = renderPostPage({ indexHtml, origin: options.appOrigin, post });
      return reply.header("Cache-Control", PAGE_CACHE).type("text/html; charset=utf-8").send(html);
    },
  );
};
