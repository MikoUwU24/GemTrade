import type { AccountSummary } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  AccountLockTimeout,
  AccountNotResettable,
  AccountResetTooSoon,
  resetAccount,
} from "@gemtrade/trading-store";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { ProblemError } from "../problem.js";
import { publishOrderChanged } from "./publish.js";
import { toAccountSummary } from "./views.js";

const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;

function mapResetError(error: unknown, accountId: string): never {
  if (error instanceof AccountResetTooSoon) {
    throw new ProblemError(
      HTTP_TOO_MANY,
      "ACCOUNT_RESET_TOO_SOON",
      `The account can be reset again at ${error.nextResetAt.toISOString()}.`,
    );
  }
  if (error instanceof AccountNotResettable) {
    throw new ProblemError(
      HTTP_CONFLICT,
      "ACCOUNT_STATUS_INACTIVE",
      `Account ${accountId} cannot be reset.`,
    );
  }
  if (error instanceof AccountLockTimeout) {
    throw new ProblemError(
      HTTP_SERVICE_UNAVAILABLE,
      "ACCOUNT_LOCK_TIMEOUT",
      "The account is busy; retry in a few seconds.",
    );
  }
  throw error;
}

export async function resetPersonalAccount(
  deps: {
    readonly db: Kysely<DB>;
    readonly redis: Redis;
    readonly marketClock: () => Date;
    readonly clock: () => Date;
    readonly log: FastifyBaseLogger;
  },
  input: { readonly accountId: string; readonly userId: string },
): Promise<AccountSummary> {
  try {
    const { account, cancelledOrderIds } = await resetAccount(deps.db, {
      accountId: input.accountId,
      now: deps.marketClock(),
      wallNow: deps.clock(),
    });
    await Promise.all(
      cancelledOrderIds.map((orderId) =>
        publishOrderChanged({
          redis: deps.redis,
          userId: input.userId,
          orderId,
          status: "cancelled",
          log: deps.log,
        }),
      ),
    );
    return toAccountSummary(account);
  } catch (error) {
    return mapResetError(error, input.accountId);
  }
}
