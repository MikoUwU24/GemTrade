import {
  alertListSchema,
  alertSchema,
  createAlertRequestSchema,
  isTickPriceCondition,
  problemSchema,
  updateAlertRequestSchema,
  validateCondition,
  type Alert,
  type AlertChangeEvent,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { assertVnInstrument, findInstrumentMarket } from "../market/guards.js";
import { AlertConditionInvalidError, ProblemError } from "../problem.js";
import { publishAlertChange } from "./publish.js";
import {
  createAlert,
  deleteAlert,
  findAlert,
  listAlerts,
  MAX_ACTIVE_ALERTS,
  updateAlertStatus,
  type CreateAlertOutcome,
  type UpdateAlertOutcome,
} from "./queries.js";

export interface AlertRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

const HTTP = {
  ok: 200,
  created: 201,
  noContent: 204,
  notFound: 404,
  conflict: 409,
  unprocessable: 422,
} as const;

const PUBLISH_TIMEOUT_MS = 1000;

const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};

const idParamsSchema = z.object({ id: z.uuid() });

function alertNotFound(id: string): ProblemError {
  return new ProblemError(HTTP.notFound, "ALERT_NOT_FOUND", `No alert ${id} for this account.`);
}

function alertLimitError(): ProblemError {
  return new ProblemError(
    HTTP.unprocessable,
    "ALERT_LIMIT",
    `An account holds at most ${String(MAX_ACTIVE_ALERTS)} active alerts; pause or delete one first.`,
  );
}

function unwrapCreateOutcome(outcome: CreateAlertOutcome, symbol: string): Alert {
  switch (outcome.kind) {
    case "ok":
      return outcome.alert;
    case "instrument_inactive":
      throw new ProblemError(
        HTTP.unprocessable,
        "ALERT_INSTRUMENT_INACTIVE",
        `Instrument ${symbol} is not listed; alerts can only be created on listed instruments.`,
      );
    case "limit":
      throw alertLimitError();
  }
}

function unwrapUpdateOutcome(outcome: UpdateAlertOutcome, id: string): Alert {
  switch (outcome.kind) {
    case "ok":
      return outcome.alert;
    case "not_found":
      throw alertNotFound(id);
    case "expired":
      throw new ProblemError(HTTP.conflict, "ALERT_EXPIRED", `Alert ${id} has expired and cannot be reactivated.`);
    case "instrument_inactive":
      throw new ProblemError(
        HTTP.conflict,
        "ALERT_INSTRUMENT_INACTIVE",
        `Alert ${id} targets an inactive instrument and cannot be reactivated.`,
      );
    case "status_conflict":
      throw new ProblemError(
        HTTP.conflict,
        "ALERT_STATUS_CONFLICT",
        `Alert ${id} is in a terminal state and cannot be modified.`,
      );
    case "limit":
      throw alertLimitError();
  }
}

async function withTimeout<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${String(milliseconds)} ms`)), milliseconds);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

// The change is already committed, so a Valkey outage must not fail the request.
async function announceChange(redis: Redis, request: FastifyRequest, event: AlertChangeEvent): Promise<void> {
  try {
    await withTimeout(publishAlertChange(redis, event), PUBLISH_TIMEOUT_MS);
  } catch (error) {
    request.log.warn({ err: error, event }, "alert change publish failed; the processor resyncs within 60 s");
  }
}

type AlertsApp = Parameters<FastifyPluginAsyncZod<AlertRoutesOptions>>[0];

function registerReadRoutes(app: AlertsApp, { db }: AlertRoutesOptions): void {
  app.get(
    "/alerts",
    {
      schema: {
        summary: "List the caller's alerts, newest first",
        response: { [HTTP.ok]: alertListSchema, ...PROBLEMS },
      },
    },
    async (request) => ({ alerts: await listAlerts(db, requireAuth(request).userId) }),
  );

  app.get(
    "/alerts/:id",
    {
      schema: {
        summary: "Get one alert belonging to the caller",
        params: idParamsSchema,
        response: { [HTTP.ok]: alertSchema, [HTTP.notFound]: problemSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const alert = await findAlert(db, { userId: requireAuth(request).userId, id: request.params.id });
      if (alert === undefined) throw alertNotFound(request.params.id);
      return alert;
    },
  );
}

function registerCreateRoute(app: AlertsApp, { db, redis, clock }: AlertRoutesOptions): void {
  app.post(
    "/alerts",
    {
      schema: {
        summary: "Create an alert (90-day expiry; at most 50 active per account)",
        body: createAlertRequestSchema,
        response: { [HTTP.created]: alertSchema, [HTTP.unprocessable]: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const instrument = await findInstrumentMarket(db, request.body.symbol);
      if (instrument !== undefined) assertVnInstrument(instrument);
      const issues = validateCondition(request.body.condition);
      if (issues.length > 0) throw new AlertConditionInvalidError(issues);

      const tickPrice = isTickPriceCondition({
        timeframe: request.body.timeframe,
        condition: request.body.condition,
      });
      const outcome = await createAlert(db, { userId, input: request.body, tickPrice, now: clock() });
      const alert = unwrapCreateOutcome(outcome, request.body.symbol);
      await announceChange(redis, request, { id: alert.id, op: "upsert" });
      return reply.code(HTTP.created).send(alert);
    },
  );
}

function registerPatchRoute(app: AlertsApp, { db, redis, clock }: AlertRoutesOptions): void {
  app.patch(
    "/alerts/:id",
    {
      schema: {
        summary: "Pause or reactivate an alert",
        params: idParamsSchema,
        body: updateAlertRequestSchema,
        response: {
          [HTTP.ok]: alertSchema,
          [HTTP.notFound]: problemSchema,
          [HTTP.conflict]: problemSchema,
          [HTTP.unprocessable]: problemSchema,
          ...PROBLEMS,
        },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const { id } = request.params;
      const outcome = await updateAlertStatus(db, {
        userId,
        id,
        status: request.body.status,
        now: clock(),
      });
      const alert = unwrapUpdateOutcome(outcome, id);
      await announceChange(redis, request, { id: alert.id, op: "upsert" });
      return alert;
    },
  );
}

function registerDeleteRoute(app: AlertsApp, { db, redis }: AlertRoutesOptions): void {
  app.delete(
    "/alerts/:id",
    {
      schema: {
        summary: "Delete an alert",
        params: idParamsSchema,
        response: { [HTTP.noContent]: z.undefined(), [HTTP.notFound]: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const deleted = await deleteAlert(db, { userId: requireAuth(request).userId, id });
      if (!deleted) throw alertNotFound(id);
      await announceChange(redis, request, { id, op: "delete" });
      return reply.code(HTTP.noContent).send();
    },
  );
}

export const alertRoutes: FastifyPluginAsyncZod<AlertRoutesOptions> = async (app, options) => {
  app.addHook("preValidation", requireVerifiedUser);
  registerReadRoutes(app, options);
  registerCreateRoute(app, options);
  registerPatchRoute(app, options);
  registerDeleteRoute(app, options);
};
