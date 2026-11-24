import type { Redis } from "ioredis";

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_SECONDS = 900;

/** BR-03 counts per email + IP, so a lock on one network never blocks the owner elsewhere. */
export function loginFailureKey({ email, ip }: { readonly email: string; readonly ip: string }): string {
  return `login_fail:${email}:${ip}`;
}

export function accountDeleteFailureKey(userId: string): string {
  return `delete_fail:${userId}`;
}

/**
 * Counts the attempt before the password is checked, so concurrent guesses cannot all slip
 * under the threshold (check-then-act). Returns false once the 5-per-15-minutes budget is spent.
 * A failed attempt keeps its increment; call `clearAttempts` after a success.
 */
export async function reserveAttempt(redis: Redis, key: string): Promise<boolean> {
  // INCR + EXPIRE NX in one transaction: the window starts at the first attempt and a crash
  // between the two commands cannot leave a counter that never expires.
  const results = await redis.multi().incr(key).expire(key, LOCKOUT_SECONDS, "NX").exec();
  const attempts = Number(results?.[0]?.[1] ?? 0);
  // Only the 5th attempt restarts the TTL: the lock then lasts a full 15 minutes, while
  // rejected attempts cannot extend it forever.
  if (attempts === MAX_FAILED_ATTEMPTS) await redis.expire(key, LOCKOUT_SECONDS);
  return attempts <= MAX_FAILED_ATTEMPTS;
}

export async function clearAttempts(redis: Redis, key: string): Promise<void> {
  await redis.del(key);
}
