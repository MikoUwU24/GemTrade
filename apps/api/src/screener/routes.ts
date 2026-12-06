import { Readable } from "node:stream";

import {
  derivativeScreenQuerySchema,
  derivativeScreenResultSchema,
  problemSchema,
  SCREENER_PRESETS,
  screenerFieldInfoSchema,
  screenQuerySchema,
  screenResultSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { selectedFields } from "./compile.js";
import { screenRowsToCsv } from "./csv.js";
import { runDerivativeScreen } from "./derivatives.js";
import { listFieldInfo } from "./fields.js";
import { getSnapshotAsOf, runScreen, SnapshotMissingError, streamScreen } from "./queries.js";

export interface ScreenerRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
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
          ...PROBLEMS,
        },
      },
    },
    async (request) => runDerivativeScreen(db, request.body, tradingDateOf(clock())),
  );
}

export const screenerRoutes: FastifyPluginAsyncZod<ScreenerRoutesOptions> = async (app, options) => {
  registerMetadataRoutes(app);
  registerRunRoute(app, options);
  registerExportRoute(app, options);
  registerDerivativesRoute(app, options);
};
