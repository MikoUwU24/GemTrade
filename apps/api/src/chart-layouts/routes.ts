import { chartLayoutResponseSchema, chartLayoutSchema, problemSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyReply } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth } from "../auth/session.js";
import { parseIfMatch } from "../http/if-match.js";
import { findInstrument } from "../market/queries.js";
import { ChartLayoutConflictError, InstrumentNotFound, ProblemError } from "../problem.js";
import { announceUserEvent } from "../watchlist/publish.js";
import { findChartLayout, layoutResponse, saveChartLayout } from "./queries.js";

interface ChartLayoutRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

const params = z.object({ symbol: z.string().regex(/^[A-Z0-9]{1,20}$/) });
const HTTP = { ok: 200, created: 201, notFound: 404, unprocessable: 422 } as const;
const ROUTE = "/chart-layouts/:symbol";
const BODY_LIMIT = 262_144;

function applyEtag(reply: FastifyReply, version: number): void {
  reply.header("ETag", `"${version}"`);
}

async function resolveSymbol(db: Kysely<DB>, symbol: string): Promise<string> {
  const result = await findInstrument(db, symbol);
  if (!result) throw new InstrumentNotFound(symbol);
  return result.actualSymbol;
}

export const chartLayoutRoutes: FastifyPluginAsyncZod<ChartLayoutRoutesOptions> = async (app, { db, redis, clock }) => {
  app.addHook("preValidation", async (request) => { requireAuth(request); });
  app.get(ROUTE, { schema: { params, response: { 200: chartLayoutResponseSchema, 404: problemSchema } } }, async (request, reply) => {
    const { symbol } = request.params;
    const { userId } = requireAuth(request);
    const storedSymbol = await resolveSymbol(db, symbol);
    const row = await findChartLayout(db, { userId, symbol: storedSymbol });
    if (!row) throw new ProblemError(HTTP.notFound, "CHART_LAYOUT_NOT_FOUND", "No chart layout has been saved for this symbol.");
    applyEtag(reply, row.version);
    return layoutResponse(db, row, symbol);
  });
  app.put(ROUTE, {
    bodyLimit: BODY_LIMIT,
    schema: { params, body: chartLayoutSchema,
      response: { 200: chartLayoutResponseSchema, 201: chartLayoutResponseSchema, 404: problemSchema, 412: problemSchema, 422: problemSchema } },
  }, async (request, reply) => {
    const { symbol } = request.params;
    const { userId } = requireAuth(request);
    const layout = request.body;
    const header = request.headers["if-match"];
    const expectedVersion = header === undefined ? null : parseIfMatch(header);
    const storedSymbol = await resolveSymbol(db, symbol);
    if (layout.compare.includes(symbol) || layout.compare.includes(storedSymbol)) {
      throw new ProblemError(HTTP.unprocessable, "VALIDATION_FAILED", "A chart cannot compare its main symbol with itself.");
    }
    const outcome = await saveChartLayout(db, { userId, symbol: storedSymbol, layout, expectedVersion, now: clock() });
    if (outcome.kind === "symbol_limit") {
      throw new ProblemError(HTTP.unprocessable, "CHART_DRAWING_SYMBOL_LIMIT", "Delete drawings from another symbol before adding more.");
    }
    if (outcome.kind === "conflict") {
      if (!outcome.row) throw new ChartLayoutConflictError(null);
      applyEtag(reply, outcome.row.version);
      throw new ChartLayoutConflictError(await layoutResponse(db, outcome.row, symbol));
    }
    const { row } = outcome;
    await announceUserEvent(redis, request, { evt: "chart_layout_changed", id: symbol, version: row.version });
    applyEtag(reply, row.version);
    return reply.code(expectedVersion === null ? HTTP.created : HTTP.ok).send(await layoutResponse(db, row, symbol));
  });
};
