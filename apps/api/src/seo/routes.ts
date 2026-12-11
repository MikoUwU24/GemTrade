import { problemSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { listNews } from "../news/queries.js";
import { ProblemError } from "../problem.js";
import { PUBLIC_PAGES, renderPublicPage, snapshotHtml, type PublicPage } from "./page.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const PAGE_CACHE = "public, max-age=60";
const SNAPSHOT_NEWS: Readonly<Record<PublicPage, number>> = { home: 10, news: 30, market: 0 };

export interface SeoRoutesOptions {
  readonly db: Kysely<DB>;
  /** The built web index.html (WEB_INDEX_HTML); null disables the route (dev server, tests). */
  readonly indexHtml: string | null;
  readonly appOrigin: string;
}

/** BR-159 (S12 R1): public pages with head tags and a text snapshot, served through Caddy. */
export const seoRoutes: FastifyPluginAsyncZod<SeoRoutesOptions> = async (app, options) => {
  app.get(
    "/page/:name",
    { schema: { params: z.object({ name: z.enum(PUBLIC_PAGES) }), response: { [HTTP_OK]: z.string(), [HTTP_NOT_FOUND]: problemSchema } } },
    async (request, reply) => {
      if (options.indexHtml === null) {
        throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", "Public pages are served only when WEB_INDEX_HTML is set.");
      }
      const page = request.params.name;
      const limit = SNAPSHOT_NEWS[page];
      const news = limit === 0 ? [] : (await listNews(options.db, { region: "vn", symbols: null, cursor: null, limit })).items;
      const html = renderPublicPage({
        indexHtml: options.indexHtml,
        page,
        origin: options.appOrigin,
        snapshot: snapshotHtml({ page, news }),
      });
      return reply.header("Cache-Control", PAGE_CACHE).type("text/html; charset=utf-8").send(html);
    },
  );
};
