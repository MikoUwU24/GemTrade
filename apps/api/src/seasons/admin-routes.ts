import {
  adminSeasonEntriesResponseSchema,
  disqualifyRequestSchema,
  meSeasonEntrySchema,
  problemSchema,
  seasonSchema,
  seasonWriteSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAdmin } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import {
  cancelSeason,
  createSeason,
  disqualifySeasonEntry,
  listAdminSeasonEntries,
  SeasonEntryNotFoundError,
  SeasonLockedError,
  SeasonNotFoundError,
  SeasonStartDateInvalidError,
  updateSeason,
} from "./queries.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

const seasonParamsSchema = z.object({ id: z.uuid() });
const ADMIN_AUTH_RESPONSES = {
  [HTTP_UNAUTHORIZED]: problemSchema,
  [HTTP_FORBIDDEN]: problemSchema,
} as const;

export interface AdminSeasonRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

function mapAdminSeasonError(error: unknown): never {
  if (error instanceof SeasonStartDateInvalidError) {
    throw new ProblemError(HTTP_BAD_REQUEST, "VALIDATION_FAILED", error.message);
  }
  if (error instanceof SeasonNotFoundError || error instanceof SeasonEntryNotFoundError) {
    throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", error.message);
  }
  if (error instanceof SeasonLockedError) {
    throw new ProblemError(HTTP_CONFLICT, "SEASON_LOCKED", error.message);
  }
  throw error;
}

function registerAdminSeasonWriteRoutes(app: FastifyInstance, options: AdminSeasonRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    "/admin/seasons",
    {
      schema: {
        body: seasonWriteSchema,
        response: { [HTTP_CREATED]: seasonSchema, [HTTP_BAD_REQUEST]: problemSchema, ...ADMIN_AUTH_RESPONSES },
      },
    },
    async (request, reply) => {
      try {
        const season = await createSeason(options.db, {
          write: request.body,
          adminUserId: request.auth!.userId,
          now: options.clock(),
        });
        return reply.code(HTTP_CREATED).send(season);
      } catch (error) {
        return mapAdminSeasonError(error);
      }
    },
  );

  typed.put(
    "/admin/seasons/:id",
    {
      schema: {
        params: seasonParamsSchema,
        body: seasonWriteSchema,
        response: {
          [HTTP_OK]: seasonSchema,
          [HTTP_BAD_REQUEST]: problemSchema,
          ...ADMIN_AUTH_RESPONSES,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
        },
      },
    },
    async (request) => {
      try {
        return await updateSeason(options.db, { seasonId: request.params.id, write: request.body, now: options.clock() });
      } catch (error) {
        return mapAdminSeasonError(error);
      }
    },
  );
}

function registerAdminSeasonLifecycleRoutes(app: FastifyInstance, options: AdminSeasonRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    "/admin/seasons/:id/cancel",
    {
      schema: {
        params: seasonParamsSchema,
        response: { [HTTP_OK]: seasonSchema, ...ADMIN_AUTH_RESPONSES, [HTTP_NOT_FOUND]: problemSchema, [HTTP_CONFLICT]: problemSchema },
      },
    },
    async (request) => {
      try {
        return await cancelSeason(options.db, { seasonId: request.params.id, now: options.clock() });
      } catch (error) {
        return mapAdminSeasonError(error);
      }
    },
  );

  typed.post(
    "/admin/seasons/:id/disqualify",
    {
      schema: {
        params: seasonParamsSchema,
        body: disqualifyRequestSchema,
        response: { [HTTP_OK]: meSeasonEntrySchema, ...ADMIN_AUTH_RESPONSES, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request) => {
      try {
        return await disqualifySeasonEntry(options.db, {
          seasonId: request.params.id,
          userId: request.body.userId,
          reason: request.body.reason,
          now: options.clock(),
        });
      } catch (error) {
        return mapAdminSeasonError(error);
      }
    },
  );
}

function registerAdminSeasonReadRoutes(app: FastifyInstance, options: AdminSeasonRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/admin/seasons/:id/entries",
    {
      schema: {
        params: seasonParamsSchema,
        response: { [HTTP_OK]: adminSeasonEntriesResponseSchema, ...ADMIN_AUTH_RESPONSES, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request) => {
      try {
        return { entries: await listAdminSeasonEntries(options.db, request.params.id) };
      } catch (error) {
        return mapAdminSeasonError(error);
      }
    },
  );
}

export const adminSeasonRoutes: FastifyPluginAsync<AdminSeasonRoutesOptions> = async (
  app: FastifyInstance,
  options,
) => {
  app.addHook("preValidation", requireAdmin);
  registerAdminSeasonWriteRoutes(app, options);
  registerAdminSeasonLifecycleRoutes(app, options);
  registerAdminSeasonReadRoutes(app, options);
};
