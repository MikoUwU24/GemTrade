import type { Me, SessionInfo } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

export type AuthTokenPurpose = "verify_email" | "reset_password";

export interface NewUser {
  readonly email: string;
  readonly passwordHash: string;
  readonly nickname: string;
  readonly now: Date;
}

export interface NewAuthToken {
  readonly tokenHash: string;
  readonly userId: string;
  readonly purpose: AuthTokenPurpose;
  readonly expiresAt: Date;
}

export interface NewSession {
  readonly userId: string;
  readonly tokenHash: string;
  readonly now: Date;
  readonly userAgent: string | null;
  readonly ip: string;
}

export interface StoredAuthToken {
  readonly userId: string;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
}

export interface StoredSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly lastSeenAt: Date;
  readonly emailVerified: boolean;
  readonly userDeleted: boolean;
  readonly role: "user" | "admin";
}

export interface UserOwned {
  readonly userId: string;
}

/** Returns the new user's id, or undefined when the (lowercased) email is already taken. */
export async function insertUser(db: Kysely<DB>, user: NewUser): Promise<string | undefined> {
  const row = await db
    .insertInto("users")
    .values({
      email: user.email,
      password_hash: user.passwordHash,
      nickname: user.nickname,
      terms_accepted_at: user.now,
      created_at: user.now,
    })
    .onConflict((conflict) =>
      conflict
        .expression(sql`lower(email)`)
        .where(sql`deleted_at`, "is", null)
        .doNothing(),
    )
    .returning("id")
    .executeTakeFirst();
  return row?.id;
}

export async function insertAuthToken(db: Kysely<DB>, token: NewAuthToken): Promise<void> {
  await db
    .insertInto("auth_tokens")
    .values({
      token_hash: token.tokenHash,
      user_id: token.userId,
      purpose: token.purpose,
      expires_at: token.expiresAt,
    })
    .execute();
}

/** Tokens of deleted users are treated as unknown. */
export async function findAuthToken(
  db: Kysely<DB>,
  lookup: { readonly tokenHash: string; readonly purpose: AuthTokenPurpose },
): Promise<StoredAuthToken | undefined> {
  return db
    .selectFrom("auth_tokens")
    .innerJoin("users", "users.id", "auth_tokens.user_id")
    .select([
      "auth_tokens.user_id as userId",
      "auth_tokens.expires_at as expiresAt",
      "auth_tokens.used_at as usedAt",
    ])
    .where("auth_tokens.token_hash", "=", lookup.tokenHash)
    .where("auth_tokens.purpose", "=", lookup.purpose)
    .where("users.deleted_at", "is", null)
    .executeTakeFirst();
}

/**
 * Marks every unused token of that purpose for the user as used, so an older link sent
 * before a resend cannot be replayed. False when `tokenHash` was already consumed (a race).
 */
export async function consumeAuthTokens(
  db: Kysely<DB>,
  token: { readonly tokenHash: string; readonly userId: string; readonly purpose: AuthTokenPurpose },
  now: Date,
): Promise<boolean> {
  const consumed = await db
    .updateTable("auth_tokens")
    .set({ used_at: now })
    .where("user_id", "=", token.userId)
    .where("purpose", "=", token.purpose)
    .where("used_at", "is", null)
    .returning("token_hash")
    .execute();
  return consumed.some((row) => row.token_hash === token.tokenHash);
}

export async function markEmailVerified(db: Kysely<DB>, userId: string, now: Date): Promise<void> {
  await db
    .updateTable("users")
    .set({ email_verified_at: now })
    .where("id", "=", userId)
    .where("email_verified_at", "is", null)
    .execute();
}

export async function findActiveUserByEmail(
  db: Kysely<DB>,
  email: string,
): Promise<{ id: string; email: string; passwordHash: string } | undefined> {
  return db
    .selectFrom("users")
    .select(["id", "email", "password_hash as passwordHash"])
    .where(sql<string>`lower(email)`, "=", email.toLowerCase())
    .where("deleted_at", "is", null)
    .executeTakeFirst();
}

export async function findPasswordHash(db: Kysely<DB>, userId: string): Promise<string> {
  const row = await db
    .selectFrom("users")
    .select("password_hash")
    .where("id", "=", userId)
    .executeTakeFirstOrThrow();
  return row.password_hash;
}

export async function updatePassword(
  db: Kysely<DB>,
  user: { readonly userId: string; readonly passwordHash: string },
): Promise<void> {
  await db.updateTable("users").set({ password_hash: user.passwordHash }).where("id", "=", user.userId).execute();
}

export async function findMe(db: Kysely<DB>, userId: string): Promise<Me> {
  const row = await db
    .selectFrom("users")
    .select(["id", "email", "nickname", "role", "email_verified_at"])
    .where("id", "=", userId)
    .executeTakeFirstOrThrow();
  return {
    id: row.id,
    email: row.email,
    nickname: row.nickname,
    role: row.role === "admin" ? "admin" : "user",
    emailVerified: row.email_verified_at !== null,
  };
}

export async function findNicknameChangedAt(db: Kysely<DB>, userId: string): Promise<Date | null> {
  const row = await db
    .selectFrom("users")
    .select("nickname_changed_at")
    .where("id", "=", userId)
    .executeTakeFirstOrThrow();
  return row.nickname_changed_at;
}

export async function updateNickname(
  db: Kysely<DB>,
  change: { readonly userId: string; readonly nickname: string; readonly now: Date },
): Promise<void> {
  await db
    .updateTable("users")
    .set({ nickname: change.nickname, nickname_changed_at: change.now })
    .where("id", "=", change.userId)
    .execute();
}

export async function markUserDeleted(db: Kysely<DB>, userId: string, now: Date): Promise<void> {
  await db.updateTable("users").set({ deleted_at: now }).where("id", "=", userId).execute();
}

export async function insertSession(db: Kysely<DB>, session: NewSession): Promise<void> {
  await db
    .insertInto("sessions")
    .values({
      user_id: session.userId,
      token_hash: session.tokenHash,
      created_at: session.now,
      last_seen_at: session.now,
      user_agent: session.userAgent,
      ip: session.ip,
    })
    .execute();
}

export async function findSessionByTokenHash(
  db: Kysely<DB>,
  tokenHash: string,
): Promise<StoredSession | undefined> {
  const row = await db
    .selectFrom("sessions")
    .innerJoin("users", "users.id", "sessions.user_id")
    .select([
      "sessions.id as sessionId",
      "sessions.user_id as userId",
      "sessions.last_seen_at as lastSeenAt",
      "users.email_verified_at as emailVerifiedAt",
      "users.deleted_at as deletedAt",
      "users.role as role",
    ])
    .where("sessions.token_hash", "=", tokenHash)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  return {
    sessionId: row.sessionId,
    userId: row.userId,
    lastSeenAt: row.lastSeenAt,
    emailVerified: row.emailVerifiedAt !== null,
    userDeleted: row.deletedAt !== null,
    role: row.role === "admin" ? "admin" : "user",
  };
}

export async function touchSession(db: Kysely<DB>, sessionId: string, now: Date): Promise<void> {
  await db.updateTable("sessions").set({ last_seen_at: now }).where("id", "=", sessionId).execute();
}

export async function deleteSession(db: Kysely<DB>, sessionId: string): Promise<void> {
  await db.deleteFrom("sessions").where("id", "=", sessionId).execute();
}

/** Scoped to the owner so one user can never delete another user's session. */
export async function deleteOwnSession(
  db: Kysely<DB>,
  session: UserOwned & { readonly sessionId: string },
): Promise<boolean> {
  const result = await db
    .deleteFrom("sessions")
    .where("id", "=", session.sessionId)
    .where("user_id", "=", session.userId)
    .executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

export async function deleteAllSessions(db: Kysely<DB>, userId: string): Promise<void> {
  await db.deleteFrom("sessions").where("user_id", "=", userId).execute();
}

export async function listSessions(
  db: Kysely<DB>,
  owner: UserOwned & { readonly currentSessionId: string },
): Promise<SessionInfo[]> {
  const rows = await db
    .selectFrom("sessions")
    .select(["id", "created_at", "last_seen_at", "user_agent"])
    .where("user_id", "=", owner.userId)
    .orderBy("last_seen_at", "desc")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
    userAgent: row.user_agent,
    current: row.id === owner.currentSessionId,
  }));
}
