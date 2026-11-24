import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

import { ProblemError } from "../problem.js";
import { type AuthTokenPurpose, consumeAuthTokens, findAuthToken, insertAuthToken } from "./queries.js";
import { tokenState } from "./session-policy.js";
import { hashToken, newOpaqueToken } from "./tokens.js";

const HOUR_MS = 3_600_000;
const VERIFY_EMAIL_LIFETIME_HOURS = 24;
const BAD_REQUEST = 400;
const GONE = 410;

const TOKEN_LIFETIME_MS: Readonly<Record<AuthTokenPurpose, number>> = {
  verify_email: VERIFY_EMAIL_LIFETIME_HOURS * HOUR_MS,
  reset_password: HOUR_MS,
};

export interface TokenRequest {
  readonly userId: string;
  readonly purpose: AuthTokenPurpose;
}

export interface PresentedToken {
  readonly token: string;
  readonly purpose: AuthTokenPurpose;
}

/** Stores only the sha256 of the link token; returns the raw token for the mail. */
export async function issueOneTimeToken(db: Kysely<DB>, request: TokenRequest, now: Date): Promise<string> {
  const { token, hash } = newOpaqueToken();
  await insertAuthToken(db, {
    tokenHash: hash,
    userId: request.userId,
    purpose: request.purpose,
    expiresAt: new Date(now.getTime() + TOKEN_LIFETIME_MS[request.purpose]),
  });
  return token;
}

function tokenUsedProblem(): ProblemError {
  return new ProblemError(GONE, "TOKEN_USED", "This link was already used; request a new one.");
}

/** Throws 400 TOKEN_INVALID / 410 TOKEN_USED / 410 TOKEN_EXPIRED; returns the owner otherwise. */
export async function checkOneTimeToken(db: Kysely<DB>, presented: PresentedToken, now: Date): Promise<string> {
  const stored = await findAuthToken(db, { tokenHash: hashToken(presented.token), purpose: presented.purpose });
  if (stored === undefined) {
    throw new ProblemError(BAD_REQUEST, "TOKEN_INVALID", "Unknown link token; request a new link.");
  }
  const state = tokenState(stored, now);
  if (state === "used") throw tokenUsedProblem();
  if (state === "expired") {
    throw new ProblemError(GONE, "TOKEN_EXPIRED", "This link has expired; request a new one.");
  }
  return stored.userId;
}

/** Marks the token used; a concurrent redemption that got there first loses with TOKEN_USED. */
export async function consumeOneTimeToken(
  db: Kysely<DB>,
  token: PresentedToken & { readonly userId: string },
  now: Date,
): Promise<void> {
  const consumed = await consumeAuthTokens(
    db,
    { tokenHash: hashToken(token.token), userId: token.userId, purpose: token.purpose },
    now,
  );
  if (!consumed) throw tokenUsedProblem();
}
