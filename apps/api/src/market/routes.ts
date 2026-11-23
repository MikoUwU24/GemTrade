import {
  barsQuerySchema,
  barsResponseSchema,
  instrumentsQuerySchema,
  instrumentsResponseSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";

import { InstrumentNotFound } from "../problem.js";
import { findInstrument, loadBars, searchInstruments } from "./queries.js";

export interface MarketRoutesOptions {
  readonly db: Kysely<DB>;
}

const PROBLEM_RESPONSES = {
  400: problemSchema,
  500: problemSchema,
};

export const marketRoutes: FastifyPluginAsyncZod<MarketRoutesOptions> = async (app, { db }) => {
  app.get(
    "/bars",
    {
      schema: {
        summary: "Daily, weekly or monthly OHLCV bars, oldest first",
        querystring: barsQuerySchema,
        response: { 200: barsResponseSchema, 404: problemSchema, ...PROBLEM_RESPONSES },
      },
    },
    async (request) => {
      const { tf, to, limit } = request.query;
      const symbol = request.query.symbol.toUpperCase();
      const instrument = await findInstrument(db, symbol);
      if (instrument === undefined) throw new InstrumentNotFound(symbol);
      const bars = await loadBars(db, { symbol, tf, to, limit });
      return { symbol, priceScale: instrument.priceScale, timeframe: tf, bars };
    },
  );

  app.get(
    "/instruments",
    {
      schema: {
        summary: "Search listed instruments by symbol prefix or name",
        querystring: instrumentsQuerySchema,
        response: { 200: instrumentsResponseSchema, ...PROBLEM_RESPONSES },
      },
    },
    async (request) => ({ instruments: await searchInstruments(db, request.query) }),
  );
};
