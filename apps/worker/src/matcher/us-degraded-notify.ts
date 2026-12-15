import { MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { insertNotification, publishNotification } from "@gemtrade/notification-store";
import { tradingDateOf } from "@gemtrade/trading-core";
import { loadMarketSessionWindow, type MarketSessionWindow } from "@gemtrade/trading-store";

import type { MatcherDeps } from "./matcher-deps.js";
import { isUsSessionDegraded, readUsLastOk } from "./us-freshness.js";

const OPEN_ORDER_STATUSES = ["open", "partially_filled"] as const;

export interface NotifyUsDegradedOptions {
  readonly now?: Date;
  readonly session?: MarketSessionWindow | null;
}

interface SentNotification {
  readonly userId: string;
  readonly notificationId: string;
}

function isInSession(session: MarketSessionWindow, now: Date): boolean {
  return now.getTime() >= session.opensAt.getTime() && now.getTime() < session.closesAt.getTime();
}

async function listUsersWithPendingUsOrders(deps: MatcherDeps): Promise<string[]> {
  const rows = await deps.db
    .selectFrom("orders as o")
    .innerJoin("paper_accounts as a", "a.id", "o.account_id")
    .innerJoin("instruments as i", "i.symbol", "o.symbol")
    .select("a.user_id")
    .distinct()
    .where("i.market", "=", "us")
    .where("o.status", "in", [...OPEN_ORDER_STATUSES])
    .where("a.user_id", "is not", null)
    .execute();
  return rows.flatMap((row) => (row.user_id === null ? [] : [row.user_id]));
}

async function insertDegradedNotifications(
  deps: MatcherDeps,
  input: { readonly userIds: readonly string[]; readonly payload: Readonly<Record<string, unknown>>; readonly dedupeKey: string; readonly now: Date },
): Promise<SentNotification[]> {
  return deps.db.transaction().execute(async (trx) => {
    const sent: SentNotification[] = [];
    for (const userId of input.userIds) {
      const notification = await insertNotification(trx, {
        userId, type: "market_degraded", payload: input.payload, createdAt: input.now, dedupeKey: input.dedupeKey,
      });
      if (notification !== null) sent.push({ userId, notificationId: notification.id });
    }
    return sent;
  });
}

async function publishDegradedNotifications(deps: MatcherDeps, sent: readonly SentNotification[]): Promise<void> {
  for (const { userId, notificationId } of sent) {
    try {
      await publishNotification(deps.redis, { userId, id: notificationId, type: "market_degraded" });
    } catch (error) {
      deps.log.warn({ err: error, userId, notificationId }, "failed to publish market_degraded notification; it stays in the inbox");
    }
  }
}

/**
 * BR-176: while the US session is degraded, tells every user with a pending US order once per
 * degraded episode. The episode is keyed by `market:us:last_ok` (unchanged until the feed is back),
 * so the `(user_id, dedupe_key)` unique index makes every later tick of the same outage a no-op.
 * Returns the number of notifications created.
 */
export async function notifyUsDegraded(deps: MatcherDeps, options: NotifyUsDegradedOptions = {}): Promise<number> {
  const now = options.now ?? deps.now();
  const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE.us);
  const session =
    options.session !== undefined ? options.session : await loadMarketSessionWindow(deps.db, { market: "us", tradingDate });
  if (session === null || !isInSession(session, now)) return 0;
  if (!(await isUsSessionDegraded(deps, { session, now }))) return 0;

  const lastOk = await readUsLastOk(deps);
  const since = lastOk?.toISOString() ?? null;
  const userIds = await listUsersWithPendingUsOrders(deps);
  const sent = await insertDegradedNotifications(deps, {
    userIds,
    payload: { market: "us", tradingDate, since },
    dedupeKey: `market_degraded:us:${since ?? tradingDate}`,
    now,
  });
  await publishDegradedNotifications(deps, sent);
  if (sent.length > 0) {
    deps.log.warn({ tradingDate, since, notified: sent.length }, "US market degraded; told users with pending US orders (BR-176)");
  }
  return sent.length;
}
