import { INTERNATIONAL_MARKETS, type InternationalMarket, MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { insertNotification, publishNotification } from "@gemtrade/notification-store";
import { isInSession, tradingDateOf } from "@gemtrade/trading-core";
import { loadMarketSessionWindow, type MarketSessionWindow } from "@gemtrade/trading-store";

import type { MatcherDeps } from "./matcher-deps.js";
import { isMarketSessionDegraded, readMarketLastOk } from "./us-freshness.js";

const OPEN_ORDER_STATUSES = ["open", "partially_filled"] as const;

export interface NotifyUsDegradedOptions {
  readonly now?: Date;
  readonly session?: MarketSessionWindow | null;
}

interface SentNotification {
  readonly userId: string;
  readonly notificationId: string;
}

function isTrading(session: MarketSessionWindow, now: Date): boolean {
  return isInSession({ ...session, breakStartsAt: session.breakStartsAt ?? null, breakEndsAt: session.breakEndsAt ?? null }, now);
}

async function listUsersWithPendingOrders(deps: MatcherDeps, market: InternationalMarket): Promise<string[]> {
  const rows = await deps.db
    .selectFrom("orders as o")
    .innerJoin("paper_accounts as a", "a.id", "o.account_id")
    .innerJoin("instruments as i", "i.symbol", "o.symbol")
    .select("a.user_id")
    .distinct()
    .where("i.market", "=", market)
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
 * BR-176: while a market's session is degraded, tells every user with a pending order on that market
 * once per degraded episode. The episode is keyed by `market:{m}:last_ok` (unchanged until the feed is
 * back), so the `(user_id, dedupe_key)` unique index makes every later tick of the same outage a
 * no-op. The TSE lunch break counts as closed. Returns the number of notifications created.
 */
export async function notifyMarketDegraded(
  deps: MatcherDeps,
  options: NotifyUsDegradedOptions & { readonly market: InternationalMarket },
): Promise<number> {
  const { market } = options;
  const now = options.now ?? deps.now();
  const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE[market]);
  const session =
    options.session !== undefined ? options.session : await loadMarketSessionWindow(deps.db, { market, tradingDate });
  if (session === null || !isTrading(session, now)) return 0;
  if (!(await isMarketSessionDegraded(deps, { market, session, now }))) return 0;

  const lastOk = await readMarketLastOk(deps, market);
  const since = lastOk?.toISOString() ?? null;
  const userIds = await listUsersWithPendingOrders(deps, market);
  const sent = await insertDegradedNotifications(deps, {
    userIds,
    payload: { market, tradingDate, since },
    dedupeKey: `market_degraded:${market}:${since ?? tradingDate}`,
    now,
  });
  await publishDegradedNotifications(deps, sent);
  if (sent.length > 0) {
    deps.log.warn(
      { market, tradingDate, since, notified: sent.length },
      `${INTERNATIONAL_MARKETS[market].exchanges.join("/")} market degraded; told users with pending orders (BR-176)`,
    );
  }
  return sent.length;
}

export async function notifyUsDegraded(deps: MatcherDeps, options: NotifyUsDegradedOptions = {}): Promise<number> {
  return notifyMarketDegraded(deps, { ...options, market: "us" });
}
