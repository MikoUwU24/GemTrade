import {
  deleteAccountBodySchema,
  forgotPasswordBodySchema,
  loginBodySchema,
  meSchema,
  problemSchema,
  registerBodySchema,
  resetPasswordBodySchema,
  sessionsResponseSchema,
  updateMeBodySchema,
  verificationEmailResultSchema,
  verifyEmailBodySchema,
  type VerificationEmailResult,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyBaseLogger } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import type { ClientIpResolver } from "../client-ip.js";
import type { Mailer, MailMessage } from "@gemtrade/mailer";
import { passwordResetMail, verificationMail } from "../mail/templates.js";
import { bumpLeaderboardGeneration } from "../leaderboard/queries.js";
import { ProblemError } from "../problem.js";
import { accountDeleteFailureKey, clearAttempts, loginFailureKey, reserveAttempt } from "./login-limiter.js";
import { checkOneTimeToken, consumeOneTimeToken, issueOneTimeToken } from "./one-time-tokens.js";
import { checkPasswordPolicy, hashPassword, verifyPassword } from "./password.js";
import {
  deleteAllSessions,
  deleteOwnSession,
  deleteSession,
  findActiveUserByEmail,
  findMe,
  findNicknameChangedAt,
  findPasswordHash,
  insertSession,
  insertUser,
  listSessions,
  markEmailVerified,
  markUserDeleted,
  updateNickname,
  updatePassword,
} from "./queries.js";
import { canChangeNickname, isSessionExpired } from "./session-policy.js";
import { clearSessionCookie, requireAuth, setSessionCookie } from "./session.js";
import { newOpaqueToken } from "./tokens.js";

export interface AuthRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly mailer: Mailer;
  readonly clock: () => Date;
  readonly appOrigin: string;
  readonly secure: boolean;
  /** Same resolver as the WS guest cap, so TRUST_PROXY cannot be used to rotate the BR-03 lockout key. */
  readonly clientIp: ClientIpResolver;
}

type AuthApp = Parameters<FastifyPluginAsyncZod<AuthRoutesOptions>>[0];

const HTTP = {
  created: 201,
  noContent: 204,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  unprocessable: 422,
  tooMany: 429,
} as const;

const RESEND_INTERVAL_SECONDS = 60;
const SESSION_USER_AGENT_MAX_LENGTH = 512;

// Unknown emails are checked against this hash (same Argon2id parameters as real ones) so a
// login for a missing account costs the same time as a wrong password.
const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$0MLeqhMMcX2m9166SOccLg$LHysJ854jgn98wt7tzXu2/gCI5dpbTEDLaXYxH/mtAw";

const PROBLEMS = { 400: problemSchema, 401: problemSchema, 500: problemSchema };
const NO_CONTENT = { 204: z.undefined(), ...PROBLEMS };

function assertPasswordPolicy(password: string): void {
  const policy = checkPasswordPolicy(password);
  if (!policy.ok) {
    throw new ProblemError(HTTP.unprocessable, policy.code, "Choose a longer, less common password.");
  }
}

/** Mail failure is expected (provider down) and must not undo the action that triggered it. */
async function deliverMail(
  mailer: Mailer,
  message: MailMessage,
  log: FastifyBaseLogger,
): Promise<VerificationEmailResult["verificationEmail"]> {
  try {
    await mailer.send(message);
    return "sent";
  } catch (error) {
    log.error({ err: error, subject: message.subject }, "mail delivery failed");
    return "failed";
  }
}

async function sendVerificationMail(
  options: AuthRoutesOptions,
  recipient: { readonly userId: string; readonly email: string },
  log: FastifyBaseLogger,
): Promise<VerificationEmailResult["verificationEmail"]> {
  const token = await issueOneTimeToken(
    options.db,
    { userId: recipient.userId, purpose: "verify_email" },
    options.clock(),
  );
  return deliverMail(options.mailer, { to: recipient.email, ...verificationMail(options.appOrigin, token) }, log);
}

function registerSignupRoutes(app: AuthApp, options: AuthRoutesOptions): void {
  const { db, clock } = options;
  app.post(
    "/register",
    {
      schema: {
        summary: "Create an account and send the verification mail",
        body: registerBodySchema,
        response: { 201: verificationEmailResultSchema, 409: problemSchema, 422: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { email, password, nickname } = request.body;
      assertPasswordPolicy(password);
      const passwordHash = await hashPassword(password);
      const userId = await insertUser(db, { email, passwordHash, nickname, now: clock() });
      if (userId === undefined) {
        throw new ProblemError(HTTP.conflict, "EMAIL_TAKEN", "An account with this email already exists.");
      }
      const verificationEmail = await sendVerificationMail(options, { userId, email }, request.log);
      return reply.code(HTTP.created).send({ verificationEmail });
    },
  );

  app.post(
    "/verify-email",
    {
      schema: {
        summary: "Confirm the account email from the mailed link",
        body: verifyEmailBodySchema,
        response: { 410: problemSchema, ...NO_CONTENT },
      },
    },
    async (request, reply) => {
      const now = clock();
      const presented = { token: request.body.token, purpose: "verify_email" } as const;
      const userId = await checkOneTimeToken(db, presented, now);
      await db.transaction().execute(async (trx) => {
        await consumeOneTimeToken(trx, { ...presented, userId }, now);
        await markEmailVerified(trx, userId, now);
      });
      return reply.code(HTTP.noContent).send(undefined);
    },
  );
}

function registerResendRoute(app: AuthApp, options: AuthRoutesOptions): void {
  app.post(
    "/resend-verification",
    {
      schema: {
        summary: "Send a fresh verification mail (at most once per 60 s)",
        response: { 200: verificationEmailResultSchema, 409: problemSchema, 429: problemSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const me = await findMe(options.db, userId);
      if (me.emailVerified) {
        throw new ProblemError(HTTP.conflict, "EMAIL_ALREADY_VERIFIED", "This account email is already verified.");
      }
      const slot = await options.redis.set(`resend_verify:${userId}`, "1", "EX", RESEND_INTERVAL_SECONDS, "NX");
      if (slot === null) {
        throw new ProblemError(HTTP.tooMany, "RESEND_TOO_SOON", "Wait 60 seconds before requesting another mail.");
      }
      return { verificationEmail: await sendVerificationMail(options, { userId, email: me.email }, request.log) };
    },
  );
}

function invalidCredentials(): ProblemError {
  return new ProblemError(HTTP.unauthorized, "INVALID_CREDENTIALS", "Wrong email or password.");
}

function registerLoginRoutes(app: AuthApp, options: AuthRoutesOptions): void {
  const { db, redis, clock } = options;
  app.post(
    "/login",
    {
      schema: {
        summary: "Log in; sets the gt_session cookie",
        body: loginBodySchema,
        response: { 429: problemSchema, ...NO_CONTENT },
      },
    },
    async (request, reply) => {
      const clientIp = options.clientIp(request);
      const failureKey = loginFailureKey({ email: request.body.email, ip: clientIp });
      if (!(await reserveAttempt(redis, failureKey))) {
        throw new ProblemError(HTTP.tooMany, "LOGIN_LOCKED", "Too many failed logins; try again in 15 minutes.");
      }
      const user = await findActiveUserByEmail(db, request.body.email);
      const passwordMatches = await verifyPassword(user?.passwordHash ?? DUMMY_PASSWORD_HASH, request.body.password);
      if (user === undefined || !passwordMatches) throw invalidCredentials();
      await clearAttempts(redis, failureKey);
      // A browser holds one gt_session cookie; the session it replaces would otherwise linger.
      if (request.auth !== null) await deleteSession(db, request.auth.sessionId);
      const { token, hash } = newOpaqueToken();
      const userAgent = request.headers["user-agent"]?.slice(0, SESSION_USER_AGENT_MAX_LENGTH) ?? null;
      await insertSession(db, { userId: user.id, tokenHash: hash, now: clock(), userAgent, ip: clientIp });
      setSessionCookie(reply, token, options);
      return reply.code(HTTP.noContent).send(undefined);
    },
  );

  app.post("/logout", { schema: { summary: "End the current session", response: NO_CONTENT } }, async (request, reply) => {
    if (request.auth !== null) await deleteSession(db, request.auth.sessionId);
    clearSessionCookie(reply, options);
    return reply.code(HTTP.noContent).send(undefined);
  });
}

function registerProfileRoutes(app: AuthApp, options: AuthRoutesOptions): void {
  const { db, clock } = options;
  app.get(
    "/me",
    { schema: { summary: "The logged-in account", response: { 200: meSchema, ...PROBLEMS } } },
    async (request) => findMe(db, requireAuth(request).userId),
  );

  app.patch(
    "/me",
    {
      schema: {
        summary: "Change the nickname (once per 30 days)",
        body: updateMeBodySchema,
        response: { 200: meSchema, 429: problemSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const now = clock();
      if (!canChangeNickname(await findNicknameChangedAt(db, userId), now)) {
        throw new ProblemError(
          HTTP.tooMany,
          "NICKNAME_CHANGE_TOO_SOON",
          "The nickname can change once every 30 days.",
        );
      }
      await updateNickname(db, { userId, nickname: request.body.nickname, now });
      await bumpLeaderboardGeneration(options.redis);
      return findMe(db, userId);
    },
  );
}

function registerSessionRoutes(app: AuthApp, options: AuthRoutesOptions): void {
  const { db, clock } = options;
  app.get(
    "/sessions",
    { schema: { summary: "Active sessions of the account", response: { 200: sessionsResponseSchema, ...PROBLEMS } } },
    async (request) => {
      const { userId, sessionId } = requireAuth(request);
      const now = clock();
      const sessions = await listSessions(db, { userId, currentSessionId: sessionId });
      return { sessions: sessions.filter((session) => !isSessionExpired(new Date(session.lastSeenAt), now)) };
    },
  );

  app.delete(
    "/sessions/:id",
    {
      schema: {
        summary: "Sign out one of the account's sessions",
        params: z.object({ id: z.uuid() }),
        response: { 404: problemSchema, ...NO_CONTENT },
      },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const deleted = await deleteOwnSession(db, { userId: auth.userId, sessionId: request.params.id });
      if (!deleted) {
        throw new ProblemError(HTTP.notFound, "SESSION_NOT_FOUND", "No such session on this account.");
      }
      if (request.params.id === auth.sessionId) clearSessionCookie(reply, options);
      return reply.code(HTTP.noContent).send(undefined);
    },
  );
}

async function startPasswordReset(options: AuthRoutesOptions, email: string, log: FastifyBaseLogger): Promise<void> {
  const user = await findActiveUserByEmail(options.db, email);
  if (user === undefined) return;
  const token = await issueOneTimeToken(options.db, { userId: user.id, purpose: "reset_password" }, options.clock());
  await deliverMail(options.mailer, { to: user.email, ...passwordResetMail(options.appOrigin, token) }, log);
}

function registerPasswordResetRoutes(app: AuthApp, options: AuthRoutesOptions): void {
  const { db, clock } = options;
  app.post(
    "/forgot-password",
    { schema: { summary: "Mail a reset link; always 204", body: forgotPasswordBodySchema, response: NO_CONTENT } },
    async (request, reply) => {
      // fire-and-forget: answering before the lookup and SMTP round-trip keeps the response
      // identical in content and timing whether or not the email has an account.
      startPasswordReset(options, request.body.email, request.log).catch((error: unknown) => {
        request.log.error({ err: error }, "password reset request failed");
      });
      return reply.code(HTTP.noContent).send(undefined);
    },
  );

  app.post(
    "/reset-password",
    {
      schema: {
        summary: "Set a new password from the mailed link; signs out every session",
        body: resetPasswordBodySchema,
        response: { 410: problemSchema, 422: problemSchema, ...NO_CONTENT },
      },
    },
    async (request, reply) => {
      const now = clock();
      const presented = { token: request.body.token, purpose: "reset_password" } as const;
      const userId = await checkOneTimeToken(db, presented, now);
      assertPasswordPolicy(request.body.password);
      const passwordHash = await hashPassword(request.body.password);
      await db.transaction().execute(async (trx) => {
        await consumeOneTimeToken(trx, { ...presented, userId }, now);
        await updatePassword(trx, { userId, passwordHash });
        // Receiving the reset mail proves the mailbox is theirs.
        await markEmailVerified(trx, userId, now);
        await deleteAllSessions(trx, userId);
      });
      clearSessionCookie(reply, options);
      return reply.code(HTTP.noContent).send(undefined);
    },
  );
}

function registerAccountRoutes(app: AuthApp, options: AuthRoutesOptions): void {
  const { db, clock } = options;
  app.delete(
    "/account",
    {
      schema: {
        summary: "Delete the account (hard-deleted after 7 days)",
        body: deleteAccountBodySchema,
        response: { 403: problemSchema, 429: problemSchema, ...NO_CONTENT },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const failureKey = accountDeleteFailureKey(userId);
      if (!(await reserveAttempt(options.redis, failureKey))) {
        throw new ProblemError(
          HTTP.tooMany,
          "ACCOUNT_DELETE_LOCKED",
          "Too many wrong passwords; try deleting the account again in 15 minutes.",
        );
      }
      if (!(await verifyPassword(await findPasswordHash(db, userId), request.body.password))) {
        throw new ProblemError(HTTP.forbidden, "INVALID_PASSWORD", "Wrong password; the account was not deleted.");
      }
      await clearAttempts(options.redis, failureKey);
      await db.transaction().execute(async (trx) => {
        await markUserDeleted(trx, userId, clock());
        await deleteAllSessions(trx, userId);
      });
      await bumpLeaderboardGeneration(options.redis);
      clearSessionCookie(reply, options);
      return reply.code(HTTP.noContent).send(undefined);
    },
  );
}

export const authRoutes: FastifyPluginAsyncZod<AuthRoutesOptions> = async (app, options) => {
  registerSignupRoutes(app, options);
  registerResendRoute(app, options);
  registerLoginRoutes(app, options);
  registerProfileRoutes(app, options);
  registerSessionRoutes(app, options);
  registerPasswordResetRoutes(app, options);
  registerAccountRoutes(app, options);
};
