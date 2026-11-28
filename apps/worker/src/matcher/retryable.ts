import { AccountLockTimeout } from "@gemtrade/trading-store";

const CONNECTION_EXCEPTION_CLASS = "08";
const SQLSTATE_LENGTH = 5;
const TRANSIENT_SQLSTATES = new Set([
  "40001", // serialization_failure
  "40P01", // deadlock_detected
  "53300", // too_many_connections
  "55P03", // lock_not_available
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
]);
const TRANSIENT_SOCKET_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN"]);
const CONNECTION_TERMINATED = /connection terminated/i;

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const { code } = error as { readonly code: unknown };
  return typeof code === "string" ? code : null;
}

/**
 * True when the failure is worth retrying unchanged (lock contention, a lost
 * or restarting DB connection — Ruling 22). Anything else is deterministic:
 * replaying the same bar against the same order will fail the same way.
 */
export function isRetryableMatcherError(error: unknown): boolean {
  if (error instanceof AccountLockTimeout) return true;
  const code = errorCode(error);
  if (code !== null) {
    if (TRANSIENT_SQLSTATES.has(code) || TRANSIENT_SOCKET_CODES.has(code)) return true;
    if (code.length === SQLSTATE_LENGTH && code.startsWith(CONNECTION_EXCEPTION_CLASS)) return true;
  }
  return error instanceof Error && CONNECTION_TERMINATED.test(error.message);
}
