import {
  problemSchema,
  SCREENER_PRESETS,
  screenerFieldInfoSchema,
  screenQuerySchema,
  screenResultSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { ProblemError } from "../problem.js";
import { listFieldInfo } from "./fields.js";
import { runScreen, SnapshotMissingError } from "./queries.js";

export interface ScreenerRoutesOptions {
  readonly db: Kysely<DB>;
}

const HTTP = {
  ok: 200,
  serviceUnavailable: 503,
} as const;

const PROBLEMS = {
  400: problemSchema,
  500: problemSchema,
};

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
    async (request) => {
      try {
        return await runScreen(db, request.body);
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
    },
  );
}

export const screenerRoutes: FastifyPluginAsyncZod<ScreenerRoutesOptions> = async (app, options) => {
  registerMetadataRoutes(app);
  registerRunRoute(app, options);
};
