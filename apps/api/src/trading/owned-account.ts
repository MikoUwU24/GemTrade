import type { DB } from "@gemtrade/db";
import { findOwnedAccount, type LockedAccount } from "@gemtrade/trading-store";
import type { Kysely } from "kysely";

import { ProblemError } from "../problem.js";

const HTTP_NOT_FOUND = 404;

export async function requireOwnedAccount(
  db: Kysely<DB>,
  accountId: string,
  userId: string,
): Promise<LockedAccount> {
  const account = await findOwnedAccount(db, { accountId, userId });
  if (account === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Account ${accountId} not found.`);
  }
  return account;
}
