import {
  BACKTEST_DAILY_RUNS,
  backtestCreateResponseSchema,
  backtestRunDetailSchema,
  backtestRunListSchema,
  backtestSpecSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { SnapshotMissingError } from "@gemtrade/screener";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { enqueueBacktestRun, findBacktestRun, listBacktestRuns } from "./queries.js";
import { resolveUniverse, type ResolvedUniverseOutcome } from "./resolve-universe.js";

export interface BacktestRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

const HTTP = {
  ok: 200,
  accepted: 202,
  badRequest: 400,
  notFound: 404,
  unprocessableEntity: 422,
  tooManyRequests: 429,
  serviceUnavailable: 503,
} as const;

const AUTH_PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};

const idParamsSchema = z.object({ id: z.uuid() });

const SNAPSHOT_MISSING_DETAIL =
  "Screener snapshot not built yet; run the build-screener job (dbt) after EOD.";

type BacktestApp = Parameters<FastifyPluginAsyncZod<BacktestRoutesOptions>>[0];

function unwrapUniverse(
  outcome: ResolvedUniverseOutcome,
): { readonly symbols: readonly string[]; readonly warnings: readonly string[] } {
  switch (outcome.kind) {
    case "ok":
      return { symbols: outcome.symbols, warnings: outcome.warnings };
    case "not_found":
      throw new ProblemError(
        HTTP.notFound,
        "NOT_FOUND",
        `No ${outcome.resource} ${outcome.id} for this account.`,
      );
    case "invalid_screen":
      throw new ProblemError(
        HTTP.unprocessableEntity,
        "SCREEN_QUERY_INVALID",
        `Saved screen ${outcome.id} query is no longer valid: ${outcome.reason}`,
      );
    case "empty":
      throw new ProblemError(
        HTTP.badRequest,
        "BACKTEST_EMPTY_UNIVERSE",
        "Resolved backtest universe has no eligible stock or ETF symbols.",
      );
  }
}

async function resolveUniverseOrProblem(
  db: Kysely<DB>,
  userId: string,
  spec: z.infer<typeof backtestSpecSchema>,
) {
  try {
    const outcome = await resolveUniverse(db, { userId, spec });
    return unwrapUniverse(outcome);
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

function registerCreateRoute(app: BacktestApp, { db, clock }: BacktestRoutesOptions): void {
  app.post(
    "/backtests",
    {
      schema: {
        summary: "Queue a new backtest run (up to 10 per VN calendar day)",
        body: backtestSpecSchema,
        response: {
          [HTTP.accepted]: backtestCreateResponseSchema,
          [HTTP.notFound]: problemSchema,
          [HTTP.unprocessableEntity]: problemSchema,
          [HTTP.tooManyRequests]: problemSchema,
          [HTTP.serviceUnavailable]: problemSchema,
          ...AUTH_PROBLEMS,
        },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const { symbols, warnings } = await resolveUniverseOrProblem(db, userId, request.body);
      const outcome = await enqueueBacktestRun(db, {
        userId,
        spec: request.body,
        resolvedSymbols: symbols,
        warnings,
        now: clock(),
      });
      if (outcome.kind === "daily_limit") {
        throw new ProblemError(
          HTTP.tooManyRequests,
          "BACKTEST_DAILY_LIMIT",
          `Daily limit of ${String(BACKTEST_DAILY_RUNS)} backtest runs reached; try again tomorrow (VN time).`,
        );
      }
      return reply.code(HTTP.accepted).send(outcome.run);
    },
  );
}

function registerReadRoutes(app: BacktestApp, { db }: BacktestRoutesOptions): void {
  app.get(
    "/backtests",
    {
      schema: {
        summary: "List up to 20 most recent backtest runs for the caller",
        response: { [HTTP.ok]: backtestRunListSchema, ...AUTH_PROBLEMS },
      },
    },
    async (request) => ({ items: await listBacktestRuns(db, requireAuth(request).userId) }),
  );

  app.get(
    "/backtests/:id",
    {
      schema: {
        summary: "Get details and results for one backtest run belonging to the caller",
        params: idParamsSchema,
        response: {
          [HTTP.ok]: backtestRunDetailSchema,
          [HTTP.notFound]: problemSchema,
          ...AUTH_PROBLEMS,
        },
      },
    },
    async (request) => {
      const run = await findBacktestRun(db, {
        userId: requireAuth(request).userId,
        id: request.params.id,
      });
      if (run === undefined) {
        throw new ProblemError(
          HTTP.notFound,
          "NOT_FOUND",
          `No backtest run ${request.params.id} for this account.`,
        );
      }
      return run;
    },
  );
}

export const backtestRoutes: FastifyPluginAsyncZod<BacktestRoutesOptions> = async (
  app,
  options,
) => {
  app.register(async (verifiedApp) => {
    verifiedApp.addHook("preValidation", requireVerifiedUser);
    registerCreateRoute(verifiedApp, options);
    registerReadRoutes(verifiedApp, options);
  });
};
