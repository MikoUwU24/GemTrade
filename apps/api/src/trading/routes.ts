import {
  accountDetailSchema,
  accountsResponseSchema,
  orderDetailSchema,
  orderPlaceBodySchema,
  orderSchema,
  ordersQuerySchema,
  ordersResponseSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import {
  ensureBaseAccount,
  findOrderWithFills,
  findOwnedAccount,
  listOrders,
} from "@gemtrade/trading-store";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { cancelOrder } from "./cancel-order.js";
import { placeOrder } from "./place-order.js";
import { RulesCache } from "./rules-cache.js";
import { toAccountDetail, toAccountSummary, toOrderDetail, toOrderDto } from "./views.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NOT_FOUND = 404;
const HTTP_UNPROCESSABLE = 422;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;

const accountParamsSchema = z.object({ accountId: z.uuid() });
const orderParamsSchema = z.object({ accountId: z.uuid(), orderId: z.uuid() });

export interface TradingRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly marketClock: () => Date;
}

async function requireOwnedAccount(db: Kysely<DB>, accountId: string, userId: string) {
  const account = await findOwnedAccount(db, { accountId, userId });
  if (account === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Account ${accountId} not found.`);
  }
  return account;
}

function withZod(app: FastifyInstance) {
  return app.withTypeProvider<ZodTypeProvider>();
}
type TypedFastify = ReturnType<typeof withZod>;

function registerAccountRoutes(
  typed: TypedFastify,
  options: TradingRoutesOptions,
): void {
  typed.get(
    "/accounts",
    { preValidation: requireVerifiedUser, schema: { response: { [HTTP_OK]: accountsResponseSchema } } },
    async (request) => {
      const account = await ensureBaseAccount(options.db, {
        userId: request.auth!.userId,
        now: options.marketClock(),
      });
      return { accounts: [toAccountSummary(account)] };
    },
  );

  typed.get(
    "/accounts/:accountId",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: accountParamsSchema,
        response: { [HTTP_OK]: accountDetailSchema, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      const [cash, positions] = await Promise.all([
        options.db.selectFrom("cash_balances").select(["available", "held"]).where("account_id", "=", account.id).executeTakeFirst(),
        options.db.selectFrom("positions").selectAll().where("account_id", "=", account.id).orderBy("symbol", "asc").execute(),
      ]);
      return toAccountDetail({ account, cash, positions });
    },
  );
}

function registerOrderRoutes(
  typed: TypedFastify,
  options: TradingRoutesOptions,
  rulesCache: RulesCache,
): void {
  typed.post(
    "/accounts/:accountId/orders",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: accountParamsSchema,
        body: orderPlaceBodySchema,
        response: {
          [HTTP_OK]: orderSchema,
          [HTTP_CREATED]: orderSchema,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
          [HTTP_UNPROCESSABLE]: problemSchema,
          [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      const result = await placeOrder(
        { db: options.db, redis: options.redis, marketClock: options.marketClock, rules: rulesCache, log: request.log },
        { accountId: account.id, userId: request.auth!.userId, body: request.body },
      );
      return reply.code(result.created ? HTTP_CREATED : HTTP_OK).send(result.order);
    },
  );

  typed.get(
    "/accounts/:accountId/orders",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: accountParamsSchema,
        querystring: ordersQuerySchema,
        response: { [HTTP_OK]: ordersResponseSchema, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      const tradingDate = request.query.tradingDate ?? tradingDateOf(options.marketClock());
      const rows = await listOrders(options.db, { accountId: account.id, tradingDate });
      return { orders: rows.map(toOrderDto) };
    },
  );
}

function registerOrderDetailAndCancelRoutes(
  typed: TypedFastify,
  options: TradingRoutesOptions,
  rulesCache: RulesCache,
): void {
  typed.get(
    "/accounts/:accountId/orders/:orderId",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: orderParamsSchema,
        response: { [HTTP_OK]: orderDetailSchema, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      const found = await findOrderWithFills(options.db, { accountId: account.id, orderId: request.params.orderId });
      if (found === undefined) {
        throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Order ${request.params.orderId} not found.`);
      }
      return toOrderDetail(found.order, found.fills);
    },
  );

  typed.post(
    "/accounts/:accountId/orders/:orderId/cancel",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: orderParamsSchema,
        response: {
          [HTTP_OK]: orderSchema,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
          [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      return cancelOrder(
        { db: options.db, redis: options.redis, marketClock: options.marketClock, rules: rulesCache, log: request.log },
        { accountId: account.id, orderId: request.params.orderId, userId: request.auth!.userId },
      );
    },
  );
}

export const tradingRoutes: FastifyPluginAsync<TradingRoutesOptions> = async (
  app: FastifyInstance,
  options,
) => {
  const typed = withZod(app);
  const rulesCache = new RulesCache(options.db, undefined, options.marketClock);
  registerAccountRoutes(typed, options);
  registerOrderRoutes(typed, options, rulesCache);
  registerOrderDetailAndCancelRoutes(typed, options, rulesCache);
};
