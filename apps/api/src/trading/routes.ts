import {
  type AccountKind,
  INTERNATIONAL_MARKET_IDS,
  INTERNATIONAL_MARKETS,
  MARKET_TIME_ZONE,
  orderDetailSchema,
  orderPlaceBodySchema,
  orderReplaceBodySchema,
  orderSchema,
  ordersQuerySchema,
  ordersResponseSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import {
  type ExchangeSession,
  findOrderWithFills,
  listOrders,
  listOrdersBySession,
  type OrderRow,
} from "@gemtrade/trading-store";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { registerAccountRoutes } from "./account-routes.js";
import { cancelOrder } from "./cancel-order.js";
import { registerChartOverlayRoute } from "./chart-overlay.js";
import { registerConditionalRoutes } from "./conditional-routes.js";
import { registerFxRoutes } from "./fx-routes.js";
import { requireOwnedAccount } from "./owned-account.js";
import { placeOrder } from "./place-order.js";
import { replaceOrder } from "./replace-order.js";
import { RulesCache } from "./rules-cache.js";
import { toOrderDetail, toOrderDto } from "./views.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NOT_FOUND = 404;
const HTTP_UNPROCESSABLE = 422;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;

const accountParamsSchema = z.object({ accountId: z.uuid() });
const orderParamsSchema = z.object({ accountId: z.uuid(), orderId: z.uuid() });

/** Today's session of every international exchange, each on its own local date (F-31). */
function internationalSessions(now: Date): readonly ExchangeSession[] {
  return INTERNATIONAL_MARKET_IDS.map((market) => ({
    exchanges: INTERNATIONAL_MARKETS[market].exchanges,
    tradingDate: tradingDateOf(now, INTERNATIONAL_MARKETS[market].timeZone),
  }));
}

/** An explicit date lists that date; otherwise VN accounts list today in Hà Nội and international ones each exchange's today. */
async function listAccountOrders(
  db: Kysely<DB>,
  input: { readonly account: { readonly id: string; readonly kind: string }; readonly tradingDate: string | undefined; readonly now: Date },
): Promise<OrderRow[]> {
  const { account, tradingDate, now } = input;
  if (tradingDate !== undefined) return listOrders(db, { accountId: account.id, tradingDate });
  if (account.kind === "international") {
    return listOrdersBySession(db, { accountId: account.id, sessions: internationalSessions(now) });
  }
  return listOrders(db, { accountId: account.id, tradingDate: tradingDateOf(now, MARKET_TIME_ZONE.vn) });
}

export interface TradingRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly marketClock: () => Date;
  readonly clock?: () => Date;
}

function withZod(app: FastifyInstance) {
  return app.withTypeProvider<ZodTypeProvider>();
}
type TypedFastify = ReturnType<typeof withZod>;

function registerPlaceOrderRoute(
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
        {
          accountId: account.id,
          accountKind: account.kind as AccountKind,
          userId: request.auth!.userId,
          body: request.body,
        },
      );
      return reply.code(result.created ? HTTP_CREATED : HTTP_OK).send(result.order);
    },
  );
}

function registerOrderRoutes(
  typed: TypedFastify,
  options: TradingRoutesOptions,
  rulesCache: RulesCache,
): void {
  registerPlaceOrderRoute(typed, options, rulesCache);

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
      const rows = await listAccountOrders(options.db, {
        account,
        tradingDate: request.query.tradingDate,
        now: options.marketClock(),
      });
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

function registerReplaceOrderRoute(
  typed: TypedFastify,
  options: TradingRoutesOptions,
  rulesCache: RulesCache,
): void {
  typed.post(
    "/accounts/:accountId/orders/:orderId/replace",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: orderParamsSchema,
        body: orderReplaceBodySchema,
        response: {
          [HTTP_OK]: orderSchema, [HTTP_CREATED]: orderSchema,
          [HTTP_NOT_FOUND]: problemSchema, [HTTP_CONFLICT]: problemSchema,
          [HTTP_UNPROCESSABLE]: problemSchema, [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      const account = await requireOwnedAccount(options.db, request.params.accountId, request.auth!.userId);
      const outcome = await replaceOrder(
        { db: options.db, redis: options.redis, marketClock: options.marketClock, rules: rulesCache, log: request.log },
        { accountId: account.id, userId: request.auth!.userId, orderId: request.params.orderId, body: request.body },
      );
      return reply.code(outcome.created ? HTTP_CREATED : HTTP_OK).send(outcome.order);
    },
  );
}

export const tradingRoutes: FastifyPluginAsync<TradingRoutesOptions> = async (
  app: FastifyInstance,
  options,
) => {
  const typed = withZod(app);
  const rulesCache = new RulesCache(options.db, undefined, options.marketClock);
  registerAccountRoutes(typed, {
    db: options.db,
    redis: options.redis,
    marketClock: options.marketClock,
    clock: options.clock ?? options.marketClock,
    rulesCache,
  });
  registerOrderRoutes(typed, options, rulesCache);
  registerOrderDetailAndCancelRoutes(typed, options, rulesCache);
  registerReplaceOrderRoute(typed, options, rulesCache);
  registerChartOverlayRoute(app, options);
  registerConditionalRoutes(app, { db: options.db, redis: options.redis, marketClock: options.marketClock, rulesCache });
  registerFxRoutes(app, { db: options.db, marketClock: options.marketClock });
};
