import { Readable } from "node:stream";

import {
  derivativeScreenQuerySchema,
  derivativeScreenResultSchema,
  problemSchema,
  SAVED_SCREENS_MAX,
  savedScreenListSchema,
  savedScreenSchema,
  savedScreenWriteSchema,
  SCREENER_PRESETS,
  screenerFieldInfoSchema,
  screenQuerySchema,
  screenResultSchema,
  type SavedScreen,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { listFieldInfo, selectedFields } from "@gemtrade/screener";
import { tradingDateOf } from "@gemtrade/trading-core";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { screenRowsToCsv } from "./csv.js";
import { runDerivativeScreen } from "./derivatives.js";
import { getSnapshotAsOf, runScreen, SnapshotMissingError, streamScreen } from "./queries.js";
import {
  createSavedScreen,
  deleteSavedScreen,
  findSavedScreen,
  listSavedScreens,
  updateSavedScreen,
  type CreateSavedScreenOutcome,
  type UpdateSavedScreenOutcome,
} from "./saved-screens.js";

export interface ScreenerRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

const HTTP = {
  ok: 200,
  created: 201,
  noContent: 204,
  notFound: 404,
  conflict: 409,
  unprocessableEntity: 422,
  serviceUnavailable: 503,
} as const;

const PROBLEMS = {
  400: problemSchema,
  500: problemSchema,
};

const AUTH_PROBLEMS = {
  ...PROBLEMS,
  401: problemSchema,
  403: problemSchema,
};

const idParamsSchema = z.object({ id: z.uuid() });

const SNAPSHOT_MISSING_DETAIL =
  "Screener snapshot not built yet; run the build-screener job (dbt) after EOD.";

const fieldsResponseSchema = z.object({
  fields: z.array(screenerFieldInfoSchema),
});

const presetSchema = z.strictObject({
  id: z.enum(["value", "growth", "momentum"]),
  name: z.string(),
  query: screenQuerySchema,
});

const presetsResponseSchema = z.object({
  presets: z.array(presetSchema),
});

type ScreenerApp = Parameters<FastifyPluginAsyncZod<ScreenerRoutesOptions>>[0];

function registerMetadataRoutes(app: ScreenerApp): void {
  app.get(
    "/screener/fields",
    {
      schema: {
        summary: "List available screener fields and their metadata",
        response: { [HTTP.ok]: fieldsResponseSchema, ...PROBLEMS },
      },
    },
    async () => ({ fields: listFieldInfo() }),
  );

  app.get(
    "/screener/presets",
    {
      schema: {
        summary: "List built-in screener presets",
        response: { [HTTP.ok]: presetsResponseSchema, ...PROBLEMS },
      },
    },
    async () => ({ presets: [...SCREENER_PRESETS] }),
  );
}

async function withSnapshotAvailable<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error: unknown) {
    if (error instanceof SnapshotMissingError) {
      throw new ProblemError(
        HTTP.serviceUnavailable,
        "SCREENER_SNAPSHOT_MISSING",
        SNAPSHOT_MISSING_DETAIL,
      );
    }
    throw error;
  }
}

function registerRunRoute(app: ScreenerApp, { db }: ScreenerRoutesOptions): void {
  app.post(
    "/screener/run",
    {
      schema: {
        summary: "Run a stock and ETF screener query against the latest snapshot and live prices",
        body: screenQuerySchema,
        response: {
          [HTTP.ok]: screenResultSchema,
          [HTTP.serviceUnavailable]: problemSchema,
          ...PROBLEMS,
        },
      },
    },
    async (request) => withSnapshotAvailable(async () => runScreen(db, request.body)),
  );
}

function registerExportRoute(app: ScreenerApp, { db }: ScreenerRoutesOptions): void {
  app.post(
    "/screener/export.csv",
    {
      preHandler: requireVerifiedUser,
      schema: {
        summary: "Export matching screener rows as a streamed RFC 4180 CSV file",
        body: screenQuerySchema,
      },
    },
    async (request, reply) => {
      const asOf = await withSnapshotAvailable(async () => getSnapshotAsOf(db));
      const fields = selectedFields(request.body);
      reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="screener-${asOf}.csv"`);
      return Readable.from(screenRowsToCsv(streamScreen(db, request.body), fields));
    },
  );
}

function registerDerivativesRoute(app: ScreenerApp, { db, clock }: ScreenerRoutesOptions): void {
  app.post(
    "/screener/derivatives",
    {
      schema: {
        summary: "Screen active covered warrants (CW) and futures contracts",
        body: derivativeScreenQuerySchema,
        response: {
          [HTTP.ok]: derivativeScreenResultSchema,
          [HTTP.unprocessableEntity]: problemSchema,
          ...PROBLEMS,
        },
      },
    },
    async (request) => runDerivativeScreen(db, request.body, tradingDateOf(clock())),
  );
}

function savedScreenNotFound(id: string): ProblemError {
  return new ProblemError(HTTP.notFound, "NOT_FOUND", `No saved screen ${id} for this account.`);
}

function savedScreenNameTaken(name: string): ProblemError {
  return new ProblemError(
    HTTP.conflict,
    "SCREEN_NAME_TAKEN",
    `A saved screen named "${name}" already exists for this account.`,
  );
}

function unwrapCreateOutcome(outcome: CreateSavedScreenOutcome, name: string): SavedScreen {
  switch (outcome.kind) {
    case "ok":
      return outcome.screen;
    case "limit":
      throw new ProblemError(
        HTTP.conflict,
        "SCREEN_LIMIT_REACHED",
        `An account holds at most ${String(SAVED_SCREENS_MAX)} saved screens; delete one first.`,
      );
    case "name_taken":
      throw savedScreenNameTaken(name);
  }
}

function unwrapUpdateOutcome(
  outcome: UpdateSavedScreenOutcome,
  id: string,
  name: string,
): SavedScreen {
  switch (outcome.kind) {
    case "ok":
      return outcome.screen;
    case "not_found":
      throw savedScreenNotFound(id);
    case "name_taken":
      throw savedScreenNameTaken(name);
  }
}

function registerSavedReadRoutes(app: ScreenerApp, { db }: ScreenerRoutesOptions): void {
  app.get(
    "/screener/saved",
    {
      schema: {
        summary: "List the caller's saved screens, most recently updated first",
        response: { [HTTP.ok]: savedScreenListSchema, ...AUTH_PROBLEMS },
      },
    },
    async (request) => ({ screens: await listSavedScreens(db, requireAuth(request).userId) }),
  );

  app.get(
    "/screener/saved/:id",
    {
      schema: {
        summary: "Get one saved screen belonging to the caller",
        params: idParamsSchema,
        response: { [HTTP.ok]: savedScreenSchema, [HTTP.notFound]: problemSchema, ...AUTH_PROBLEMS },
      },
    },
    async (request) => {
      const screen = await findSavedScreen(db, {
        userId: requireAuth(request).userId,
        id: request.params.id,
      });
      if (screen === undefined) throw savedScreenNotFound(request.params.id);
      return screen;
    },
  );
}

function registerSavedCreateRoute(app: ScreenerApp, { db, clock }: ScreenerRoutesOptions): void {
  app.post(
    "/screener/saved",
    {
      schema: {
        summary: "Save a screener query (at most 20 per account)",
        body: savedScreenWriteSchema,
        response: {
          [HTTP.created]: savedScreenSchema,
          [HTTP.conflict]: problemSchema,
          ...AUTH_PROBLEMS,
        },
      },
    },
    async (request, reply) => {
      const outcome = await createSavedScreen(db, {
        userId: requireAuth(request).userId,
        write: request.body,
        now: clock(),
      });
      return reply.code(HTTP.created).send(unwrapCreateOutcome(outcome, request.body.name));
    },
  );
}

function registerSavedUpdateRoute(app: ScreenerApp, { db, clock }: ScreenerRoutesOptions): void {
  app.put(
    "/screener/saved/:id",
    {
      schema: {
        summary: "Update a saved screen's name, query, or notification flag",
        params: idParamsSchema,
        body: savedScreenWriteSchema,
        response: {
          [HTTP.ok]: savedScreenSchema,
          [HTTP.notFound]: problemSchema,
          [HTTP.conflict]: problemSchema,
          ...AUTH_PROBLEMS,
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const outcome = await updateSavedScreen(db, {
        userId: requireAuth(request).userId,
        id,
        write: request.body,
        now: clock(),
      });
      return unwrapUpdateOutcome(outcome, id, request.body.name);
    },
  );
}

function registerSavedDeleteRoute(app: ScreenerApp, { db }: ScreenerRoutesOptions): void {
  app.delete(
    "/screener/saved/:id",
    {
      schema: {
        summary: "Delete a saved screen",
        params: idParamsSchema,
        response: { [HTTP.noContent]: z.undefined(), [HTTP.notFound]: problemSchema, ...AUTH_PROBLEMS },
      },
    },
    async (request, reply) => {
      const deleted = await deleteSavedScreen(db, {
        userId: requireAuth(request).userId,
        id: request.params.id,
      });
      if (!deleted) throw savedScreenNotFound(request.params.id);
      return reply.code(HTTP.noContent).send();
    },
  );
}

function registerSavedRunRoute(app: ScreenerApp, { db }: ScreenerRoutesOptions): void {
  app.post(
    "/screener/saved/:id/run",
    {
      schema: {
        summary: "Run a saved screen's stored query against the latest snapshot and live prices",
        params: idParamsSchema,
        response: {
          [HTTP.ok]: screenResultSchema,
          [HTTP.notFound]: problemSchema,
          [HTTP.unprocessableEntity]: problemSchema,
          [HTTP.serviceUnavailable]: problemSchema,
          ...AUTH_PROBLEMS,
        },
      },
    },
    async (request) => {
      const screen = await findSavedScreen(db, {
        userId: requireAuth(request).userId,
        id: request.params.id,
      });
      if (screen === undefined) throw savedScreenNotFound(request.params.id);
      if (screen.query === null) {
        throw new ProblemError(
          HTTP.unprocessableEntity,
          "SCREEN_QUERY_INVALID",
          screen.invalidReason ?? `Saved screen ${request.params.id} query is no longer valid.`,
        );
      }
      const { query } = screen;
      return withSnapshotAvailable(async () => runScreen(db, query));
    },
  );
}

function registerSavedRoutes(app: ScreenerApp, options: ScreenerRoutesOptions): void {
  app.register(async (savedApp) => {
    savedApp.addHook("preValidation", requireVerifiedUser);
    registerSavedReadRoutes(savedApp, options);
    registerSavedCreateRoute(savedApp, options);
    registerSavedUpdateRoute(savedApp, options);
    registerSavedDeleteRoute(savedApp, options);
    registerSavedRunRoute(savedApp, options);
  });
}

export const screenerRoutes: FastifyPluginAsyncZod<ScreenerRoutesOptions> = async (app, options) => {
  registerMetadataRoutes(app);
  registerRunRoute(app, options);
  registerExportRoute(app, options);
  registerDerivativesRoute(app, options);
  registerSavedRoutes(app, options);
};
