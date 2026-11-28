export const IDLE_TIMEOUT_MS = 60_000;

export function isIdle(lastSeenMs: number, nowMs: number, timeoutMs = IDLE_TIMEOUT_MS): boolean {
  return nowMs - lastSeenMs >= timeoutMs;
}
