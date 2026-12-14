import {
  performanceQuerySchema,
  performanceResultSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { getUserPerformance, PerformanceDataMissingError } from "./queries.js";

export interface PerformanceRoutesOptions {
  readonly db: Kysely<DB>;
}

const HTTP = {
  ok: 200,
  serviceUnavailable: 503,
} as const;

const AUTH_PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};

const PERFORMANCE_DATA_MISSING_DETAIL =
  "Benchmark performance data not built yet; run the dbt benchmark_daily job.";

export const performanceRoutes: FastifyPluginAsyncZod<PerformanceRoutesOptions> = async (
  app,
  { db },
) => {
  app.get(
    "/performance",
    {
      preValidation: requireVerifiedUser,
      schema: {
        summary: "Get normalized portfolio performance series and BR-90 metrics against a benchmark",
        querystring: performanceQuerySchema,
        response: {
          [HTTP.ok]: performanceResultSchema,
          [HTTP.serviceUnavailable]: problemSchema,
          ...AUTH_PROBLEMS,
        },
      },
    },
    async (request) => {
      try {
        return await getUserPerformance({ db, log: request.log }, requireAuth(request).userId, request.query);
      } catch (error: unknown) {
        if (error instanceof PerformanceDataMissingError) {
          throw new ProblemError(
            HTTP.serviceUnavailable,
            "PERFORMANCE_DATA_MISSING",
            PERFORMANCE_DATA_MISSING_DETAIL,
          );
        }
        throw error;
      }
    },
  );
};
