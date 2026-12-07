import type { DB } from "@gemtrade/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Kysely } from "kysely";

import { ProblemError } from "../problem.js";
import { deleteSession, findSessionByTokenHash, touchSession } from "./queries.js";
import { isSessionExpired } from "./session-policy.js";
import { hashToken } from "./tokens.js";

export const SESSION_COOKIE = "gt_session";

const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const LAST_SEEN_WRITE_INTERVAL_MS = 60_000;
// Browsers cap cookie lifetime at 400 days; the server enforces the 30-day sliding expiry,
// so the cookie only has to outlive it.
const COOKIE_MAX_AGE_SECONDS = 34_560_000; // 400 days

export interface SessionAuth {
  readonly userId: string;
  readonly sessionId: string;
  readonly emailVerified: boolean;
  readonly role: "user" | "admin";
}

declare module "fastify" {
  interface FastifyRequest {
    /** Null for guests: no cookie, or one naming an unknown, expired or deleted-user session. */
    auth: SessionAuth | null;
  }
}

// Our token is base64url, so no percent-decoding is needed; the first gt_session pair wins,
// matching how browsers order cookies (most specific path first).
export function readSessionToken(cookieHeader: string | undefined): string | undefined {
  if (cookieHeader === undefined) return undefined;
  for (const pair of cookieHeader.split(";")) {
    const separator = pair.indexOf("=");
    if (separator !== -1 && pair.slice(0, separator).trim() === SESSION_COOKIE) {
      const token = pair.slice(separator + 1).trim();
      return token === "" ? undefined : token;
    }
  }
  return undefined;
}

/**
 * Shared with the WS gateway (P2d). Deletes the row of an expired or deleted-user session;
 * refreshes `last_seen_at` at most once a minute to keep reads cheap.
 */
export async function resolveSession(
  db: Kysely<DB>,
  cookieHeader: string | undefined,
  now: Date,
): Promise<SessionAuth | null> {
  const token = readSessionToken(cookieHeader);
  if (token === undefined) return null;
  const session = await findSessionByTokenHash(db, hashToken(token));
  if (session === undefined) return null;
  if (session.userDeleted || isSessionExpired(session.lastSeenAt, now)) {
    await deleteSession(db, session.sessionId);
    return null;
  }
  if (now.getTime() - session.lastSeenAt.getTime() >= LAST_SEEN_WRITE_INTERVAL_MS) {
    await touchSession(db, session.sessionId, now);
  }
  return {
    userId: session.userId,
    sessionId: session.sessionId,
    emailVerified: session.emailVerified,
    role: session.role,
  };
}

export interface SessionCookieOptions {
  readonly secure: boolean;
}

export function setSessionCookie(reply: FastifyReply, token: string, options: SessionCookieOptions): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: options.secure,
    maxAge: COOKIE_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(reply: FastifyReply, options: SessionCookieOptions): void {
  reply.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: "lax", path: "/", secure: options.secure });
}

export function registerSessionResolver(
  app: FastifyInstance,
  deps: { readonly db: Kysely<DB>; readonly clock: () => Date } & SessionCookieOptions,
): void {
  app.decorateRequest("auth", null);
  app.addHook("onRequest", async (request, reply) => {
    // Parses the header itself: this root hook can run before @fastify/cookie's own onRequest.
    const cookieHeader = request.headers.cookie;
    // eslint-disable-next-line no-param-reassign -- populating a declared request decoration is Fastify's hook contract
    request.auth = await resolveSession(deps.db, cookieHeader, deps.clock());
    if (request.auth === null && readSessionToken(cookieHeader) !== undefined) {
      clearSessionCookie(reply, deps);
    }
  });
}

export function requireAuth(request: Pick<FastifyRequest, "auth">): SessionAuth {
  if (request.auth === null) {
    throw new ProblemError(
      UNAUTHORIZED,
      "UNAUTHENTICATED",
      "No valid session; log in via POST /api/v1/auth/login.",
    );
  }
  return request.auth;
}

/** preHandler for routes that need a verified account (BR-02: unverified users are guests). */
export async function requireVerifiedUser(request: FastifyRequest): Promise<void> {
  const auth = requireAuth(request);
  if (!auth.emailVerified) {
    throw new ProblemError(
      FORBIDDEN,
      "EMAIL_NOT_VERIFIED",
      "Verify the account email first (POST /api/v1/auth/verify-email); unverified accounts are guests.",
    );
  }
}

/** preValidation/preHandler for admin-only routes (401 guest, 403 non-admin). */
export async function requireAdmin(request: FastifyRequest): Promise<void> {
  const auth = requireAuth(request);
  if (auth.role !== "admin") {
    throw new ProblemError(FORBIDDEN, "FORBIDDEN", "Admin role is required for this endpoint.");
  }
}
