import { z } from "zod";

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;
export const NICKNAME_MIN_LENGTH = 3;
export const NICKNAME_MAX_LENGTH = 30;
export const USER_ROLES = ["user", "admin"] as const;

/** Stored lowercase so the case-insensitive unique index on users matches what clients send. */
const emailSchema = z.string().trim().toLowerCase().pipe(z.email());

const nicknameSchema = z.string().trim().min(NICKNAME_MIN_LENGTH).max(NICKNAME_MAX_LENGTH);

export const registerBodySchema = z.object({
  email: emailSchema,
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  nickname: nicknameSchema,
  acceptTerms: z.literal(true),
});

/** No length rule on login: a weak legacy password must fail as INVALID_CREDENTIALS, not as a 400. */
export const loginBodySchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

export const meSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  nickname: z.string(),
  role: z.enum(USER_ROLES),
  emailVerified: z.boolean(),
});

export const sessionInfoSchema = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
});

export type RegisterBody = z.infer<typeof registerBodySchema>;
export type LoginBody = z.infer<typeof loginBodySchema>;
export type Me = z.infer<typeof meSchema>;
export type SessionInfo = z.infer<typeof sessionInfoSchema>;
