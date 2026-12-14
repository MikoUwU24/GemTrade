import {
  SYMBOL_MAX_LENGTH,
  accountDetailSchema,
  accountResetResponseSchema,
  accountsResponseSchema,
  openInternationalAccountResponseSchema,
  problemSchema,
  tradingInfoSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  ensurePersonalAccounts,
  listUserAccounts,
} from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { loadAccountDetail } from "./account-detail.js";
import { openPersonalInternationalAccount } from "./international-account.js";
import { requireOwnedAccount } from "./owned-account.js";
import { resetPersonalAccount } from "./reset-account.js";
import type { RulesCache } from "./rules-cache.js";
import { loadTradingInfo } from "./trading-info.js";
import { toAccountSummary } from "./views.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_TOO_MANY = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;

const accountParamsSchema = z.object({ accountId: z.uuid() });
const symbolParamsSchema = z.object({ symbol: z.string().min(1).max(SYMBOL_MAX_LENGTH) });

export interface AccountRoutesDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly marketClock: () => Date;
  readonly clock: () => Date;
  readonly rulesCache: RulesCache;
}

function registerAccountReadRoutes(app: FastifyInstance, deps: AccountRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    "/accounts",
    { preValidation: requireVerifiedUser, schema: { response: { [HTTP_OK]: accountsResponseSchema } } },
    async (request) => {
      const userId = request.auth!.userId;
      await ensurePersonalAccounts(deps.db, { userId, now: deps.marketClock() });
      const accounts = await listUserAccounts(deps.db, userId);
      return { accounts: accounts.map(toAccountSummary) };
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
      const account = await requireOwnedAccount(deps.db, request.params.accountId, request.auth!.userId);
      return loadAccountDetail(
        { db: deps.db, redis: deps.redis, marketClock: deps.marketClock, log: request.log },
        account,
      );
    },
  );
}

function registerAccountResetRoute(app: FastifyInstance, deps: AccountRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    "/accounts/:accountId/reset",
    {
      preValidation: requireVerifiedUser,
      schema: {
        params: accountParamsSchema,
        response: {
          [HTTP_CREATED]: accountResetResponseSchema,
          [HTTP_NOT_FOUND]: problemSchema,
          [HTTP_CONFLICT]: problemSchema,
          [HTTP_TOO_MANY]: problemSchema,
          [HTTP_SERVICE_UNAVAILABLE]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      const account = await requireOwnedAccount(deps.db, request.params.accountId, request.auth!.userId);
      if (account.purpose === "competition") {
        throw new ProblemError(
          HTTP_CONFLICT,
          "ACCOUNT_NOT_RESETTABLE",
          `Competition account ${account.id} cannot be reset.`,
        );
      }
      const summary = await resetPersonalAccount(
        {
          db: deps.db,
          redis: deps.redis,
          marketClock: deps.marketClock,
          clock: deps.clock,
          log: request.log,
        },
        { accountId: account.id, userId: request.auth!.userId },
      );
      return reply.code(HTTP_CREATED).send({ account: summary });
    },
  );
}

function registerTradingInfoRoute(app: FastifyInstance, deps: AccountRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    "/instruments/:symbol/trading-info",
    {
      schema: {
        params: symbolParamsSchema,
        response: { [HTTP_OK]: tradingInfoSchema, [HTTP_NOT_FOUND]: problemSchema, [HTTP_UNPROCESSABLE]: problemSchema },
      },
    },
    async (request) =>
      loadTradingInfo(
        {
          db: deps.db,
          redis: deps.redis,
          rules: deps.rulesCache,
          marketClock: deps.marketClock,
          log: request.log,
        },
        request.params.symbol,
      ),
  );
}

function registerInternationalAccountRoute(app: FastifyInstance, deps: AccountRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    "/trading/accounts/international",
    {
      preValidation: requireVerifiedUser,
      schema: {
        response: {
          [HTTP_CREATED]: openInternationalAccountResponseSchema,
          [HTTP_CONFLICT]: problemSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await openPersonalInternationalAccount(
        {
          db: deps.db,
          marketClock: deps.marketClock,
          rulesCache: deps.rulesCache,
          log: request.log,
        },
        request.auth!.userId,
      );
      return reply.code(HTTP_CREATED).send(result);
    },
  );
}

export function registerAccountRoutes(app: FastifyInstance, deps: AccountRoutesDeps): void {
  registerAccountReadRoutes(app, deps);
  registerInternationalAccountRoute(app, deps);
  registerAccountResetRoute(app, deps);
  registerTradingInfoRoute(app, deps);
}
