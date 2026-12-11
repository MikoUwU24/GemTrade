import {
  marketMetaQuerySchema,
  marketMetaResponseSchema,
  problemSchema,
  volumeSpikesQuerySchema,
  volumeSpikesResponseSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { OverviewCaches } from "./overview.js";

const HTTP_OK = 200;
const META_CACHE = "public, max-age=600";
const SPIKES_CACHE = "public, max-age=5";

export interface OverviewRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  /** The market clock: replay mode measures the session mark on replay time. */
  readonly marketClock: () => Date;
}

/** F-22: heatmap metadata (R7) and volume spikes (R8) for /market. */
export const marketOverviewRoutes: FastifyPluginAsyncZod<OverviewRoutesOptions> = async (app, options) => {
  const caches = new OverviewCaches({ db: options.db, redis: options.redis, clock: options.marketClock, log: app.log });

  app.get(
    "/market/meta",
    { schema: { querystring: marketMetaQuerySchema, response: { [HTTP_OK]: marketMetaResponseSchema, 400: problemSchema } } },
    async (request, reply) => {
      void reply.header("Cache-Control", META_CACHE);
      return caches.readMeta(request.query.group);
    },
  );

  app.get(
    "/market/volume-spikes",
    { schema: { querystring: volumeSpikesQuerySchema, response: { [HTTP_OK]: volumeSpikesResponseSchema, 400: problemSchema } } },
    async (request, reply) => {
      void reply.header("Cache-Control", SPIKES_CACHE);
      return caches.readSpikes({ group: request.query.group, k: request.query.k });
    },
  );
};
