import type { Redis } from "ioredis";

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_SECONDS = 900;

/** BR-03 counts per email + IP, so a lock on one network never blocks the owner elsewhere. */
export interface LoginAttempt {
  readonly email: string;
  readonly ip: string;
}

function failureKey({ email, ip }: LoginAttempt): string {
  return `login_fail:${email}:${ip}`;
}

export async function isLoginLocked(redis: Redis, attempt: LoginAttempt): Promise<boolean> {
  const failures = Number((await redis.get(failureKey(attempt))) ?? 0);
  return failures >= MAX_FAILED_LOGINS;
}

export async function recordFailedLogin(redis: Redis, attempt: LoginAttempt): Promise<void> {
  const key = failureKey(attempt);
  // INCR + EXPIRE NX in one transaction: the 15-minute window starts at the first failure
  // and a crash between the two commands cannot leave a counter that never expires.
  const results = await redis.multi().incr(key).expire(key, LOCKOUT_SECONDS, "NX").exec();
  const failures = Number(results?.[0]?.[1] ?? 0);
  // The lock itself lasts a full 15 minutes from the failure that triggered it.
  if (failures >= MAX_FAILED_LOGINS) await redis.expire(key, LOCKOUT_SECONDS);
}

export async function clearFailedLogins(redis: Redis, attempt: LoginAttempt): Promise<void> {
  await redis.del(failureKey(attempt));
}
