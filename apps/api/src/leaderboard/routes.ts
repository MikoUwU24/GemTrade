import {
  leaderboardQuerySchema,
  leaderboardResponseSchema,
  problemSchema,
  type LeaderboardResponse,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import {
  computeLeaderboard,
  LEADERBOARD_CACHE_TTL_SECONDS,
  leaderboardCacheKey,
} from "./queries.js";

export interface LeaderboardRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
const LEADERBOARD_CACHE_CONTROL = `public, max-age=${String(LEADERBOARD_CACHE_TTL_SECONDS)}`;

function parseCachedLeaderboard(raw: string): LeaderboardResponse | null {
  try {
    const parsed = leaderboardResponseSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const leaderboardRoutes: FastifyPluginAsyncZod<LeaderboardRoutesOptions> = async (
  app,
  { db, redis, clock },
) => {
  app.get(
    "/leaderboard",
    {
      schema: {
        summary: "Public opt-in personal leaderboard ranked by 1m or 3m TWR (BR-96)",
        querystring: leaderboardQuerySchema,
        response: {
          [HTTP_OK]: leaderboardResponseSchema,
          [HTTP_BAD_REQUEST]: problemSchema,
          [HTTP_SERVER_ERROR]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      const { range, kind } = request.query;
      const cacheKey = leaderboardCacheKey(kind, range);
      reply.header("Cache-Control", LEADERBOARD_CACHE_CONTROL);

      const cachedRaw = await redis.get(cacheKey);
      if (cachedRaw !== null) {
        const cached = parseCachedLeaderboard(cachedRaw);
        if (cached !== null) {
          return cached;
        }
      }

      const result = await computeLeaderboard(db, { range, kind, now: clock() });
      await redis.set(cacheKey, JSON.stringify(result), "EX", LEADERBOARD_CACHE_TTL_SECONDS);
      return result;
    },
  );
};
