import {
  MARKET_TIME_ZONE,
  SYMBOL_MAX_LENGTH,
  barsQuerySchema,
  barsResponseSchema,
  instrumentDetailSchema,
  instrumentsQuerySchema,
  instrumentsResponseSchema,
  problemSchema,
  quotesQuerySchema,
  quotesResponseSchema,
  sessionResponseSchema,
  type Market,
  type Timeframe,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { InstrumentNotFound, ProblemError } from "../problem.js";
import {
  findInstrument,
  findInstrumentDetail,
  isIntradayTimeframe,
  loadBars,
  resolveUsPriceClass,
  searchInstruments,
} from "./queries.js";
import { loadQuotesSnapshot, loadSessionStatus, readLatestQuoteTimestamp, vnTradingDate } from "./quotes.js";
import { TtlCache } from "./ttl-cache.js";

export interface MarketRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

type MarketApp = Parameters<FastifyPluginAsyncZod<MarketRoutesOptions>>[0];

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const EPOCH_MS_PATTERN = /^\d+$/;
const HTTP_BAD_REQUEST = 400;
// /session is polled by every board tab; the newest quote ts only feeds a "delay" badge.
const LATEST_QUOTE_TS_TTL_MS = 5000;

const PROBLEM_RESPONSES = {
  400: problemSchema,
  500: problemSchema,
};

function validateRangeParameter(value: string | undefined, tf: Timeframe, name: string): void {
  if (value === undefined) return;
  const intraday = isIntradayTimeframe(tf);
  const valid = intraday ? EPOCH_MS_PATTERN.test(value) : ISO_DATE_PATTERN.test(value);
  if (!valid) {
    throw new ProblemError(
      HTTP_BAD_REQUEST,
      "VALIDATION_FAILED",
      `Parameter '${name}' must be ${intraday ? "epoch milliseconds" : "YYYY-MM-DD"} for timeframe ${tf}.`,
    );
  }
}

function barsCacheControl(options: {
  readonly to: string | undefined;
  readonly tf: Timeframe;
  readonly now: Date;
  readonly market: Market;
}): string {
  const { to, tf, now, market } = options;
  if (to === undefined) return "no-store";
  const timeZone = MARKET_TIME_ZONE[market];
  const today = vnTradingDate(now, timeZone);
  const toDate = isIntradayTimeframe(tf) ? vnTradingDate(new Date(Number(to)), timeZone) : to;
  return toDate < today ? "public, max-age=86400" : "no-store";
}

function registerBarsRoute(app: MarketApp, { db, clock }: MarketRoutesOptions): void {
  app.get(
    "/bars",
    {
      schema: {
        summary: "Intraday, daily, weekly or monthly OHLCV bars, oldest first",
        querystring: barsQuerySchema,
        response: { 200: barsResponseSchema, 404: problemSchema, 422: problemSchema, ...PROBLEM_RESPONSES },
      },
    },
    async (request, reply) => {
      const { tf, from, to, limit } = request.query;
      validateRangeParameter(from, tf, "from");
      validateRangeParameter(to, tf, "to");
      const symbol = request.query.symbol.toUpperCase();
      const found = await findInstrument(db, symbol, clock());
      if (found === undefined) throw new InstrumentNotFound(symbol);
      const priceClass = found.market === "us" ? await resolveUsPriceClass(db, found.actualSymbol) : undefined;
      const bars = await loadBars(db, {
        symbol: found.actualSymbol,
        tf,
        from,
        to,
        limit,
        market: found.market,
        priceClass,
      });
      void reply.header("Cache-Control", barsCacheControl({ to, tf, now: clock(), market: found.market }));
      return { symbol, priceScale: found.instrument.priceScale, timeframe: tf, bars };
    },
  );
}

function registerInstrumentsRoutes(app: MarketApp, { db, clock }: MarketRoutesOptions): void {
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

  app.get(
    "/instruments/:symbol",
    {
      schema: {
        summary: "Instrument detail including CW or futures metadata",
        params: z.object({ symbol: z.string().min(1).max(SYMBOL_MAX_LENGTH) }),
        response: { 200: instrumentDetailSchema, 404: problemSchema, ...PROBLEM_RESPONSES },
      },
    },
    async (request, reply) => {
      const symbol = request.params.symbol.toUpperCase();
      const detail = await findInstrumentDetail(db, symbol, clock());
      if (detail === undefined) throw new InstrumentNotFound(symbol);
      // An alias's liveSymbol moves on the monthly roll, so it must not outlive the day in caches.
      const isAlias = detail.liveSymbol !== detail.symbol;
      void reply.header("Cache-Control", isAlias ? "max-age=60" : "max-age=3600");
      return detail;
    },
  );
}

function registerQuotesAndSessionRoutes(app: MarketApp, options: MarketRoutesOptions): void {
  const latestQuoteTs = new TtlCache({
    ttlMs: LATEST_QUOTE_TS_TTL_MS,
    clock: options.clock,
    load: () => readLatestQuoteTimestamp(options.redis, app.log),
  });
  app.get(
    "/quotes",
    {
      schema: {
        summary: "Latest quotes snapshot by symbol list or group",
        querystring: quotesQuerySchema,
        response: { 200: quotesResponseSchema, 404: problemSchema, ...PROBLEM_RESPONSES },
      },
    },
    async (request, reply) => {
      const snapshot = await loadQuotesSnapshot({ ...options, log: request.log }, request.query, request.auth?.userId);
      void reply.header("Cache-Control", "max-age=1");
      return snapshot;
    },
  );

  app.get(
    "/session",
    {
      schema: {
        summary: "Current market session phase, active feed source and data delay",
        response: { 200: sessionResponseSchema, ...PROBLEM_RESPONSES },
      },
    },
    async (request, reply) => {
      const status = await loadSessionStatus({ ...options, log: request.log }, () => latestQuoteTs.read());
      void reply.header("Cache-Control", "max-age=5");
      return status;
    },
  );
}

export const marketRoutes: FastifyPluginAsyncZod<MarketRoutesOptions> = async (app, options) => {
  registerBarsRoute(app, options);
  registerInstrumentsRoutes(app, options);
  registerQuotesAndSessionRoutes(app, options);
};
