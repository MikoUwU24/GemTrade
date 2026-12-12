import {
  SYMBOL_MAX_LENGTH,
  dividendsResponseSchema,
  peersResponseSchema,
  problemSchema,
  shareholdersResponseSchema,
  statementsResponseSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { ProblemError } from "../problem.js";
import { findCompanyType, instrumentExists, loadDividends, loadPeers, loadShareholders, loadStatements } from "./queries.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const CACHE = "public, max-age=3600";
const PROBLEMS = { 400: problemSchema, [HTTP_NOT_FOUND]: problemSchema };
const params = z.object({ symbol: z.string().trim().toUpperCase().min(1).max(SYMBOL_MAX_LENGTH) });

export interface FundamentalsRoutesOptions {
  readonly db: Kysely<DB>;
}

function notFound(symbol: string): ProblemError {
  return new ProblemError(HTTP_NOT_FOUND, "FUNDAMENTALS_NOT_FOUND", `No fundamentals for ${symbol}; sync-financials has not covered it.`);
}

/** F-25: multi-period statements, industry peers, major shareholders and dividends (BR-130, BR-131). */
export const fundamentalsRoutes: FastifyPluginAsyncZod<FundamentalsRoutesOptions> = async (app, { db }) => {
  app.get(
    "/fundamentals/:symbol/statements",
    {
      schema: {
        params,
        querystring: z.object({ period: z.enum(["year", "quarter"]).default("year") }),
        response: { [HTTP_OK]: statementsResponseSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { symbol } = request.params;
      const companyType = await findCompanyType(db, symbol);
      if (companyType === null) throw notFound(symbol);
      const body = await loadStatements(db, { symbol, companyType, period: request.query.period, log: request.log });
      return reply.header("Cache-Control", CACHE).send(body);
    },
  );

  app.get(
    "/fundamentals/:symbol/peers",
    { schema: { params, response: { [HTTP_OK]: peersResponseSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const { symbol } = request.params;
      if (!(await instrumentExists(db, symbol))) throw notFound(symbol);
      return reply.header("Cache-Control", CACHE).send(await loadPeers(db, symbol));
    },
  );

  app.get(
    "/fundamentals/:symbol/shareholders",
    { schema: { params, response: { [HTTP_OK]: shareholdersResponseSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const { symbol } = request.params;
      if (!(await instrumentExists(db, symbol))) throw notFound(symbol);
      return reply.header("Cache-Control", CACHE).send(await loadShareholders(db, symbol));
    },
  );

  app.get(
    "/fundamentals/:symbol/dividends",
    { schema: { params, response: { [HTTP_OK]: dividendsResponseSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const { symbol } = request.params;
      if (!(await instrumentExists(db, symbol))) throw notFound(symbol);
      return reply.header("Cache-Control", CACHE).send(await loadDividends(db, symbol));
    },
  );
};
