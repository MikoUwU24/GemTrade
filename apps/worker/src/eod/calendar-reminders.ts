import type { InternalJobResult } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { insertNotification, publishNotification } from "@gemtrade/notification-store";
import { addTradingSessions, cwLastTradingTitle, exDateTitle } from "@gemtrade/trading-store";
import { type Kysely, sql } from "kysely";

import type { MatcherDeps } from "../matcher/matcher-deps.js";

interface ReminderEvent {
  /** `ca:<corporate_actions.id>:ex_date` or `cw:<symbol>:last_trading` (calendar_reminders_sent key). */
  readonly key: string;
  readonly symbol: string;
  readonly kind: "ex_date" | "cw_last_trading";
  readonly date: string;
  readonly title: string;
}

/** Stock/ETF ex-dates (not conflicting) and CW last trading days falling on `date`. */
async function listReminderEvents(db: Kysely<DB>, date: string): Promise<ReminderEvent[]> {
  const actions = await db
    .selectFrom("corporate_actions as ca")
    .innerJoin("instruments as i", "i.symbol", "ca.symbol")
    .select(["ca.id", "ca.symbol", "ca.kind", "ca.cash_per_share", "ca.ratio_numerator", "ca.ratio_denominator"])
    .where("ca.ex_date", "=", date)
    .where("ca.status", "<>", "conflict")
    .where("i.market", "=", "vn")
    .where("i.kind", "in", ["stock", "etf"])
    .execute();
  const warrants = await db
    .selectFrom("cw_details as cw")
    .innerJoin("instruments as i", "i.symbol", "cw.symbol")
    .select("cw.symbol")
    .where("i.market", "=", "vn")
    .where("cw.last_trading_date", "=", date)
    .execute();
  return [
    ...actions.map((action) => ({
      key: `ca:${String(action.id)}:ex_date`,
      symbol: action.symbol,
      kind: "ex_date" as const,
      date,
      title: exDateTitle(action),
    })),
    ...warrants.map((warrant) => ({
      key: `cw:${warrant.symbol}:last_trading`,
      symbol: warrant.symbol,
      kind: "cw_last_trading" as const,
      date,
      title: cwLastTradingTitle(warrant.symbol),
    })),
  ];
}

/**
 * One transaction per event: mark every holder not yet reminded (`ON CONFLICT DO NOTHING`), then
 * insert a notification only for the rows this run marked. A rerun or a crash after commit sends
 * nothing twice (RF10); a crash before commit leaves nothing marked.
 */
async function remindHolders(
  deps: MatcherDeps,
  input: { readonly event: ReminderEvent; readonly tradingDate: string },
): Promise<ReadonlyArray<{ readonly userId: string; readonly notificationId: string }>> {
  const { event, tradingDate } = input;
  const now = deps.now();
  return deps.db.transaction().execute(async (trx) => {
    const marked = await trx
      .insertInto("calendar_reminders_sent")
      .columns(["user_id", "event_key", "trading_date", "created_at"])
      .expression((eb) =>
        eb
          .selectFrom("positions as p")
          .innerJoin("paper_accounts as a", "a.id", "p.account_id")
          .select([
            "a.user_id as user_id",
            sql.lit(event.key).as("event_key"),
            sql<string>`${tradingDate}::date`.as("trading_date"),
            sql<Date>`${now}::timestamptz`.as("created_at"),
          ])
          .distinct()
          .where("p.symbol", "=", event.symbol)
          .where("a.kind", "=", "base")
          .where("a.status", "=", "active")
          .where("a.user_id", "is not", null)
          .where(sql<number>`p.qty_available + p.qty_held + p.qty_pending`, ">", 0),
      )
      .onConflict((oc) => oc.columns(["user_id", "event_key"]).doNothing())
      .returning("user_id")
      .execute();
    const sent: { userId: string; notificationId: string }[] = [];
    for (const { user_id: userId } of marked) {
      const notification = await insertNotification(trx, {
        userId,
        type: "calendar_event",
        payload: { symbol: event.symbol, kind: event.kind, date: event.date, title: event.title },
        createdAt: now,
      });
      if (notification !== null) sent.push({ userId, notificationId: notification.id });
    }
    return sent;
  });
}

async function publishReminders(
  deps: MatcherDeps,
  sent: ReadonlyArray<{ readonly userId: string; readonly notificationId: string }>,
): Promise<void> {
  for (const { userId, notificationId } of sent) {
    try {
      await publishNotification(deps.redis, { userId, id: notificationId, type: "calendar_event" });
    } catch (error) {
      deps.log.warn({ err: error, userId, notificationId }, "failed to publish calendar_event notification; it stays in the inbox");
    }
  }
}

/** F-24 / BR-129: on trading date D, remind holders of events on the next trading session. */
export async function runCalendarReminders(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const nextSession = await addTradingSessions(deps.db, { from: tradingDate, sessions: 1 });
  const events = await listReminderEvents(deps.db, nextSession);
  let notifications = 0;
  for (const event of events) {
    const sent = await remindHolders(deps, { event, tradingDate });
    notifications += sent.length;
    await publishReminders(deps, sent);
  }
  return {
    job: "calendar-reminders",
    tradingDate,
    status: "success",
    rows: notifications,
    detail: { nextSession, events: events.length, notifications },
  };
}
