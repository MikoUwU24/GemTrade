import {
  accountDetailSchema,
  accountResetResponseSchema,
  accountsResponseSchema,
  problemSchema,
  tradingInfoSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  ensurePersonalAccounts,
  findOwnedAccount,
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
import { resetPersonalAccount } from "./reset-account.js";
import type { RulesCache } from "./rules-cache.js";
import { loadTradingInfo } from "./trading-info.js";
import { toAccountSummary } from "./views.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const SYMBOL_MAX_LENGTH = 20;

const accountParamsSchema = z.object({ accountId: z.uuid() });
const symbolParamsSchema = z.object({ symbol: z.string().min(1).max(SYMBOL_MAX_LENGTH) });

export interface AccountRoutesDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly marketClock: () => Date;
  readonly clock: () => Date;
  readonly rulesCache: RulesCache;
}

async function requireOwnedAccount(db: Kysely<DB>, accountId: string, userId: string) {
  const account = await findOwnedAccount(db, { accountId, userId });
  if (account === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Account ${accountId} not found.`);
  }
  return account;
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
        { db: deps.db, redis: deps.redis, marketClock: deps.marketClock },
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
        response: { [HTTP_OK]: tradingInfoSchema, [HTTP_NOT_FOUND]: problemSchema },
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

export function registerAccountRoutes(app: FastifyInstance, deps: AccountRoutesDeps): void {
  registerAccountReadRoutes(app, deps);
  registerAccountResetRoute(app, deps);
  registerTradingInfoRoute(app, deps);
}
