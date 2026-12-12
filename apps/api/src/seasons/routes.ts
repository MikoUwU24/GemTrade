import {
  meSeasonEntrySchema,
  meSeasonsResponseSchema,
  problemSchema,
  seasonListSchema,
  seasonSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { assertVnInstrument } from "../market/guards.js";
import { ProblemError } from "../problem.js";
import {
  findSeasonById,
  joinSeason,
  listMySeasons,
  listSeasons,
  SeasonAlreadyJoinedError,
  SeasonMarketUnsupportedError,
  SeasonNotFoundError,
  SeasonRegistrationClosedError,
} from "./queries.js";
import { registerPublicStandingsRoutes } from "./standings.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;

const seasonParamsSchema = z.object({ id: z.uuid() });

export interface SeasonRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

function mapJoinSeasonError(error: unknown): never {
  if (error instanceof SeasonNotFoundError) {
    throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", error.message);
  }
  if (error instanceof SeasonMarketUnsupportedError) {
    assertVnInstrument({ symbol: error.seasonId, market: error.market });
  }
  if (error instanceof SeasonRegistrationClosedError) {
    throw new ProblemError(HTTP_CONFLICT, "SEASON_REGISTRATION_CLOSED", error.message);
  }
  if (error instanceof SeasonAlreadyJoinedError) {
    throw new ProblemError(HTTP_CONFLICT, "SEASON_ALREADY_JOINED", error.message);
  }
  throw error;
}

function registerPublicSeasonRoutes(app: FastifyInstance, options: SeasonRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/seasons",
    { schema: { response: { [HTTP_OK]: seasonListSchema } } },
    async () => ({ seasons: await listSeasons(options.db, options.clock()) }),
  );

  typed.get(
    "/seasons/:id",
    {
      schema: {
        params: seasonParamsSchema,
        response: { [HTTP_OK]: seasonSchema, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request) => {
      const season = await findSeasonById(options.db, {
        seasonId: request.params.id,
        now: options.clock(),
      });
      if (season === undefined) {
        throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Season ${request.params.id} not found.`);
      }
      return season;
    },
  );
}

function registerUserSeasonRoutes(app: FastifyInstance, options: SeasonRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/me/seasons",
    {
      schema: {
        response: { [HTTP_OK]: meSeasonsResponseSchema, [HTTP_UNAUTHORIZED]: problemSchema },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      const entries = await listMySeasons(options.db, { userId: auth.userId, now: options.clock() });
      return { entries };
    },
  );

  typed.post(
    "/seasons/:id/entries",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: seasonParamsSchema,
        response: {
          [HTTP_CREATED]: meSeasonEntrySchema,
          [HTTP_UNAUTHORIZED]: problemSchema,
          [HTTP_FORBIDDEN]: problemSchema,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
          [HTTP_UNPROCESSABLE]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      try {
        const entry = await joinSeason(options.db, {
          seasonId: request.params.id,
          userId: request.auth!.userId,
          now: options.clock(),
        });
        return reply.code(HTTP_CREATED).send(entry);
      } catch (error) {
        return mapJoinSeasonError(error);
      }
    },
  );
}

export const seasonRoutes: FastifyPluginAsync<SeasonRoutesOptions> = async (
  app: FastifyInstance,
  options,
) => {
  registerPublicSeasonRoutes(app, options);
  registerPublicStandingsRoutes(app, options);
  registerUserSeasonRoutes(app, options);
};
