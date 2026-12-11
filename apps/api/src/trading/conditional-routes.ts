import {
  conditionalOrderCreateBodySchema,
  conditionalReplaceBodySchema,
  conditionalOrderSchema,
  conditionalOrdersResponseSchema,
  conditionalStatusSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireVerifiedUser } from "../auth/session.js";
import { cancelConditionalOrder, createConditionalOrders, listAccountConditionalOrders } from "./conditional-orders.js";
import { requireOwnedAccount } from "./owned-account.js";
import { replaceConditionalOrder } from "./replace-conditional.js";
import type { RulesCache } from "./rules-cache.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;

const accountParamsSchema = z.object({ accountId: z.uuid() });
const conditionalParamsSchema = z.object({ accountId: z.uuid(), conditionalOrderId: z.uuid() });
const listQuerySchema = z.object({ status: conditionalStatusSchema.optional() });

export interface ConditionalRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly marketClock: () => Date;
  readonly rulesCache: RulesCache;
}

/** F-26 routes (spec §3.6); owned-account checks as for orders. */
function withZod(app: FastifyInstance) {
  return app.withTypeProvider<ZodTypeProvider>();
}
type TypedFastify = ReturnType<typeof withZod>;

export function registerConditionalRoutes(app: FastifyInstance, options: ConditionalRoutesOptions): void {
  const typed = withZod(app);
  registerListRoute(typed, options);
  registerCreateRoute(typed, options);
  registerCancelRoute(typed, options);
  registerReplaceRoute(typed, options);
}

function registerReplaceRoute(typed: TypedFastify, options: ConditionalRoutesOptions): void {
  typed.post(
    "/accounts/:accountId/conditional-orders/:conditionalOrderId/replace",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: conditionalParamsSchema, body: conditionalReplaceBodySchema,
        response: {
          [HTTP_OK]: conditionalOrderSchema, [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema, [HTTP_UNPROCESSABLE]: problemSchema,
          [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      return replaceConditionalOrder(
        { db: options.db, redis: options.redis, marketClock: options.marketClock, rules: options.rulesCache, log: request.log },
        { accountId: account.id, userId: request.auth!.userId, conditionalOrderId: request.params.conditionalOrderId, body: request.body },
      );
    },
  );
}

function registerListRoute(typed: TypedFastify, options: ConditionalRoutesOptions): void {
  typed.get(
    "/accounts/:accountId/conditional-orders",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: accountParamsSchema,
        querystring: listQuerySchema,
        response: { [HTTP_OK]: conditionalOrdersResponseSchema, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      const conditionalOrders = await listAccountConditionalOrders(options.db, {
        accountId: account.id,
        ...(request.query.status === undefined ? {} : { status: request.query.status }),
      });
      return { conditionalOrders };
    },
  );
}

function registerCreateRoute(typed: TypedFastify, options: ConditionalRoutesOptions): void {
  typed.post(
    "/accounts/:accountId/conditional-orders",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: accountParamsSchema,
        body: conditionalOrderCreateBodySchema,
        response: {
          [HTTP_OK]: conditionalOrdersResponseSchema,
          [HTTP_CREATED]: conditionalOrdersResponseSchema,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
          [HTTP_UNPROCESSABLE]: problemSchema,
          [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      const result = await createConditionalOrders(
        { db: options.db, redis: options.redis, marketClock: options.marketClock, rules: options.rulesCache, log: request.log },
        { accountId: account.id, body: request.body },
      );
      return reply.code(result.created ? HTTP_CREATED : HTTP_OK).send({ conditionalOrders: result.conditionalOrders });
    },
  );
}

function registerCancelRoute(typed: TypedFastify, options: ConditionalRoutesOptions): void {
  typed.delete(
    "/accounts/:accountId/conditional-orders/:conditionalOrderId",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: conditionalParamsSchema,
        response: {
          [HTTP_OK]: conditionalOrderSchema,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
          [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      return cancelConditionalOrder(
        { db: options.db, marketClock: options.marketClock },
        { accountId: account.id, conditionalOrderId: request.params.conditionalOrderId },
      );
    },
  );
}
