import type { MarketStatusValue } from "@gemtrade/contracts";

/** BR-176: a market's feed silent this long inside its session puts the market in degraded mode. */
export const US_DEGRADED_AFTER_MS = 1_800_000;

export interface SessionBounds {
  readonly opensAt: Date;
  readonly closesAt: Date;
}

/**
 * True when no successful update arrived for `US_DEGRADED_AFTER_MS` of session time. The silence is
 * counted from `last_ok`, or from the open when `last_ok` is older or missing, and is measured at
 * `min(at, closesAt)`: after the close the answer is the one the session ended with, so a dead
 * producer stays visible, and a post-close poll (`last_ok >= closesAt`) clears it.
 */
export function isFeedStale(input: {
  readonly lastOk: Date | null;
  readonly session: SessionBounds;
  readonly at: Date;
}): boolean {
  const { lastOk, session, at } = input;
  const referenceMs = Math.max(lastOk?.getTime() ?? session.opensAt.getTime(), session.opensAt.getTime());
  const measuredAtMs = Math.min(at.getTime(), session.closesAt.getTime());
  return measuredAtMs - referenceMs >= US_DEGRADED_AFTER_MS;
}

/**
 * Market status read by the API and the worker without trusting the producer to be alive: outside the
 * session `closed`; inside it `degraded` when the producer said so or when `last_ok` is stale.
 */
export function deriveMarketStatus(input: {
  readonly storedStatus: MarketStatusValue | null;
  readonly lastOk: Date | null;
  readonly session: SessionBounds | null;
  readonly at: Date;
}): MarketStatusValue {
  const { storedStatus, lastOk, session, at } = input;
  if (session === null) return "closed";
  const atMs = at.getTime();
  if (atMs < session.opensAt.getTime() || atMs >= session.closesAt.getTime()) return "closed";
  if (storedStatus === "degraded" || isFeedStale({ lastOk, session, at })) return "degraded";
  return "open";
}
