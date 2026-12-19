import { chartLayoutResponseSchema, chartLayoutSchema, marketSymbolSchema, problemSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import { resolveFuturesAlias } from "@gemtrade/trading-store";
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

const params = z.object({ symbol: marketSymbolSchema });
const HTTP = { ok: 200, created: 201, forbidden: 403, notFound: 404, unprocessable: 422 } as const;
const ROUTE = "/chart-layouts/:symbol";
const BODY_LIMIT = 262_144;

function applyEtag(reply: FastifyReply, version: number): void {
  reply.header("ETag", `"${version}"`);
}

async function resolveSymbol(db: Kysely<DB>, symbol: string, now: Date): Promise<string> {
  const resolved = await resolveFuturesAlias(db, { symbol, tradingDate: tradingDateOf(now) });
  const result = resolved && await findInstrument(db, resolved.contract, now);
  if (!result) throw new InstrumentNotFound(symbol);
  return result.actualSymbol;
}

export const chartLayoutRoutes: FastifyPluginAsyncZod<ChartLayoutRoutesOptions> = async (app, { db, redis, clock }) => {
  app.addHook("preValidation", async (request) => {
    const { userId } = requireAuth(request);
    const expected = request.headers["x-expected-user"];
    if (expected !== undefined && expected !== userId) {
      throw new ProblemError(HTTP.forbidden, "FORBIDDEN", "The signed-in user changed. Reload before editing the chart.");
    }
  });
  app.get(ROUTE, { schema: { params, response: { 200: chartLayoutResponseSchema, 404: problemSchema } } }, async (request, reply) => {
    const { symbol } = request.params;
    const { userId } = requireAuth(request);
    const instrumentSymbol = await resolveSymbol(db, symbol, clock());
    const row = await findChartLayout(db, { userId, symbol });
    if (!row) throw new ProblemError(HTTP.notFound, "CHART_LAYOUT_NOT_FOUND", "No chart layout has been saved for this symbol.");
    applyEtag(reply, row.version);
    return layoutResponse(db, row, instrumentSymbol);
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
    const now = clock();
    const instrumentSymbol = await resolveSymbol(db, symbol, now);
    if (layout.compare.includes(symbol) || layout.compare.includes(instrumentSymbol)) {
      throw new ProblemError(HTTP.unprocessable, "VALIDATION_FAILED", "A chart cannot compare its main symbol with itself.");
    }
    const outcome = await saveChartLayout(db, { userId, symbol, instrumentSymbol, layout, expectedVersion, now });
    if (outcome.kind === "symbol_limit") {
      throw new ProblemError(HTTP.unprocessable, "CHART_DRAWING_SYMBOL_LIMIT", "Delete drawings from another symbol before adding more.");
    }
    if (outcome.kind === "conflict") {
      if (!outcome.row) throw new ChartLayoutConflictError(null);
      applyEtag(reply, outcome.row.version);
      throw new ChartLayoutConflictError(await layoutResponse(db, outcome.row, instrumentSymbol));
    }
    const { row } = outcome;
    await announceUserEvent(redis, request, { evt: "chart_layout_changed", id: symbol, version: row.version });
    applyEtag(reply, row.version);
    return reply.code(expectedVersion === null ? HTTP.created : HTTP.ok).send(await layoutResponse(db, row, instrumentSymbol));
  });
};
