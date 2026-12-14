import {
  fxOrderCreateSchema,
  fxOrderListResponseSchema,
  fxOrderSchema,
  fxRatesResponseSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";

import { requireVerifiedUser } from "../auth/session.js";
import { cancelFxOrder, type FxOrdersDeps, listFxOrders, listLatestFxRates, placeFxOrder } from "./fx-orders.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;

// Unwrap the .refine() so same-currency payloads reach placeFxOrder and return 422 FX_SAME_CURRENCY.
const fxOrderRequestBodySchema = z.object(fxOrderCreateSchema.shape);
const fxOrderParamsSchema = z.object({ id: z.uuid() });

function withZod(app: FastifyInstance) {
  return app.withTypeProvider<ZodTypeProvider>();
}
type TypedFastify = ReturnType<typeof withZod>;

function registerCreateFxOrderRoute(typed: TypedFastify, deps: FxOrdersDeps): void {
  typed.post(
    "/trading/fx-orders",
    {
      preValidation: requireVerifiedUser,
      schema: {
        body: fxOrderRequestBodySchema,
        response: {
          [HTTP_OK]: fxOrderSchema,
          [HTTP_CREATED]: fxOrderSchema,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
          [HTTP_UNPROCESSABLE]: problemSchema,
          [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await placeFxOrder(deps, {
        userId: request.auth!.userId,
        body: request.body,
      });
      return reply.code(outcome.created ? HTTP_CREATED : HTTP_OK).send(outcome.order);
    },
  );
}

function registerDeleteAndListFxOrderRoutes(typed: TypedFastify, deps: FxOrdersDeps): void {
  typed.delete(
    "/trading/fx-orders/:id",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: fxOrderParamsSchema,
        response: {
          [HTTP_OK]: fxOrderSchema,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
          [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request) =>
      cancelFxOrder(deps, {
        userId: request.auth!.userId,
        orderId: request.params.id,
      }),
  );

  typed.get(
    "/trading/fx-orders",
    {
      preValidation: requireVerifiedUser,
      schema: {
        response: {
          [HTTP_OK]: fxOrderListResponseSchema,
        },
      },
    },
    async (request) => ({ orders: await listFxOrders(deps, request.auth!.userId) }),
  );

  typed.get(
    "/trading/fx-rates",
    {
      preValidation: requireVerifiedUser,
      schema: {
        response: {
          [HTTP_OK]: fxRatesResponseSchema,
        },
      },
    },
    async () => listLatestFxRates(deps.db),
  );
}

export function registerFxRoutes(app: FastifyInstance, deps: FxOrdersDeps): void {
  const typed = withZod(app);
  registerCreateFxOrderRoute(typed, deps);
  registerDeleteAndListFxOrderRoutes(typed, deps);
}
