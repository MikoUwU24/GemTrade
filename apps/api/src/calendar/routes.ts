import {
  calendarEventsResponseSchema,
  calendarQuerySchema,
  CALENDAR_MAX_SPAN_DAYS,
  isCalendarRangeValid,
  problemSchema,
  type CalendarScope,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { FastifyRequest } from "fastify";
import type { Kysely } from "kysely";

import { requireAuth } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { listCalendarEvents, listHeldSymbols, listWatchlistSymbols } from "./queries.js";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_UNPROCESSABLE = 422;

export interface CalendarRoutesOptions {
  readonly db: Kysely<DB>;
}

/** Scope "all" is public; "watchlist" and "holdings" read the signed-in user's symbols (401 without a session). */
async function symbolsForScope(
  db: Kysely<DB>,
  input: { readonly scope: CalendarScope; readonly request: Pick<FastifyRequest, "auth"> },
): Promise<readonly string[] | null> {
  if (input.scope === "all") return null;
  const { userId } = requireAuth(input.request);
  return input.scope === "watchlist" ? listWatchlistSymbols(db, userId) : listHeldSymbols(db, userId);
}

/** F-24: GET /calendar/events (spec §4.1). */
export const calendarRoutes: FastifyPluginAsyncZod<CalendarRoutesOptions> = async (app, options) => {
  app.get(
    "/calendar/events",
    {
      schema: {
        querystring: calendarQuerySchema,
        response: {
          [HTTP_OK]: calendarEventsResponseSchema,
          [HTTP_UNAUTHORIZED]: problemSchema,
          [HTTP_UNPROCESSABLE]: problemSchema,
        },
      },
    },
    async (request) => {
      const { from, to, scope } = request.query;
      if (!isCalendarRangeValid(from, to)) {
        throw new ProblemError(
          HTTP_UNPROCESSABLE,
          "CALENDAR_RANGE_INVALID",
          `Range ${from}..${to} is invalid: 'to' must not be before 'from' and the span is at most ${String(CALENDAR_MAX_SPAN_DAYS)} days.`,
        );
      }
      const symbols = await symbolsForScope(options.db, { scope, request });
      return { events: await listCalendarEvents(options.db, { range: { from, to }, symbols }) };
    },
  );
};
