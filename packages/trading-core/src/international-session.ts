/** Trading session window with an optional intraday break (e.g. TSE lunch 11:30–12:30 JST). */
export interface SessionWindow {
  readonly opensAt: Date;
  readonly closesAt: Date;
  readonly breakStartsAt: Date | null;
  readonly breakEndsAt: Date | null;
}

/** True when `at` falls inside `[opensAt, closesAt)` and outside `[breakStartsAt, breakEndsAt)`. */
export function isInSession(session: SessionWindow | null, at: Date): boolean {
  if (session === null) return false;
  const atMs = at.getTime();
  if (atMs < session.opensAt.getTime() || atMs >= session.closesAt.getTime()) return false;
  if (session.breakStartsAt !== null && session.breakEndsAt !== null) {
    if (atMs >= session.breakStartsAt.getTime() && atMs < session.breakEndsAt.getTime()) {
      return false;
    }
  }
  return true;
}

/** Elapsed session milliseconds in `[from, to)` clamped to `[opensAt, closesAt)`, break excluded. */
export function sessionMsBetween(session: SessionWindow, from: Date, to: Date): number {
  const startMs = Math.max(from.getTime(), session.opensAt.getTime());
  const endMs = Math.min(to.getTime(), session.closesAt.getTime());
  if (endMs <= startMs) return 0;
  const rawElapsed = endMs - startMs;
  if (session.breakStartsAt === null || session.breakEndsAt === null) {
    return rawElapsed;
  }
  const overlapStart = Math.max(startMs, session.breakStartsAt.getTime());
  const overlapEnd = Math.min(endMs, session.breakEndsAt.getTime());
  const overlap = overlapEnd > overlapStart ? overlapEnd - overlapStart : 0;
  return rawElapsed - overlap;
}
