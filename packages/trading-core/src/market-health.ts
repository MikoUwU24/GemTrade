import type { MarketStatusValue } from "@gemtrade/contracts";

import { isInSession, sessionMsBetween, type SessionWindow } from "./international-session.js";

/** BR-176: a market's feed silent this long inside its session puts the market in degraded mode. */
export const DEGRADED_AFTER_MS = 1_800_000;

/** @deprecated Use `DEGRADED_AFTER_MS`. Kept for existing US imports. */
export const US_DEGRADED_AFTER_MS = DEGRADED_AFTER_MS;

export interface SessionBounds {
  readonly opensAt: Date;
  readonly closesAt: Date;
  readonly breakStartsAt?: Date | null;
  readonly breakEndsAt?: Date | null;
}

function toSessionWindow(session: SessionBounds): SessionWindow {
  return {
    opensAt: session.opensAt,
    closesAt: session.closesAt,
    breakStartsAt: session.breakStartsAt ?? null,
    breakEndsAt: session.breakEndsAt ?? null,
  };
}

/**
 * True when no successful update arrived for `DEGRADED_AFTER_MS` of session time (break excluded).
 * The silence is counted from `last_ok`, or from the open when `last_ok` is older or missing, and
 * is clamped at `closesAt`: after the close the answer is the one the session ended with, so a dead
 * producer stays visible, and a post-close poll (`last_ok >= closesAt`) clears it.
 */
export function isFeedStale(input: {
  readonly lastOk: Date | null;
  readonly session: SessionBounds;
  readonly at: Date;
}): boolean {
  const { lastOk, session, at } = input;
  const reference = lastOk ?? session.opensAt;
  return sessionMsBetween(toSessionWindow(session), reference, at) >= DEGRADED_AFTER_MS;
}

/**
 * Market status read by the API and the worker without trusting the producer to be alive: outside
 * the session (including any intraday break) `closed`; inside it `degraded` when the producer said
 * so or when `last_ok` is stale.
 */
export function deriveMarketStatus(input: {
  readonly storedStatus: MarketStatusValue | null;
  readonly lastOk: Date | null;
  readonly session: SessionBounds | null;
  readonly at: Date;
}): MarketStatusValue {
  const { storedStatus, lastOk, session, at } = input;
  if (session === null || !isInSession(toSessionWindow(session), at)) return "closed";
  if (storedStatus === "degraded" || isFeedStale({ lastOk, session, at })) return "degraded";
  return "open";
}
