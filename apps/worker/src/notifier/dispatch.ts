import { notificationTypeSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { EMAIL_DAILY_CAP, insertNotification, loadSettings, planDeliveries } from "@gemtrade/notification-store";
import { type Kysely, sql, type Transaction } from "kysely";

import type { WorkerLogger } from "../publish.js";
import { sendDue, type SenderDeps } from "./send.js";

export interface NotifierDeps {
  readonly db: Kysely<DB>;
  readonly now: () => Date;
  readonly log: WorkerLogger;
}

export interface NotifierLoopDeps extends NotifierDeps {
  readonly sender?: SenderDeps;
}

export interface NotifierLoopOptions {
  readonly pollMs: number;
  readonly batchSize?: number;
  readonly signal: AbortSignal;
}

interface PendingNotificationRow {
  readonly id: string;
  readonly user_id: string;
  readonly type: string;
  readonly created_at: Date;
}

interface DispatchContext {
  readonly trx: Transaction<DB>;
  readonly now: Date;
  readonly todayVnDate: string;
  readonly plannedEmailsByUser: Map<string, number>;
}

const DEFAULT_BATCH_SIZE = 50;
const MAX_DISPATCH_AGE_HOURS = 24;
const VN_UTC_OFFSET_HOURS = 7;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1_000;
const MS_PER_HOUR = MINUTES_PER_HOUR * SECONDS_PER_MINUTE * MS_PER_SECOND;
const MAX_DISPATCH_AGE_MS = MAX_DISPATCH_AGE_HOURS * MS_PER_HOUR;
const VN_UTC_OFFSET_MS = VN_UTC_OFFSET_HOURS * MS_PER_HOUR;
const ISO_DATE_LENGTH = 10;

function formatVnDate(date: Date): string {
  return new Date(date.getTime() + VN_UTC_OFFSET_MS).toISOString().slice(0, ISO_DATE_LENGTH);
}

async function countEmailsSentToday(
  trx: Transaction<DB>,
  userId: string,
  todayVnDate: string,
): Promise<number> {
  const result = await sql<{ count: string }>`
    SELECT COUNT(DISTINCT COALESCE(nd.digest_id, nd.id))::text AS count
    FROM notification_deliveries nd
    JOIN notifications n ON n.id = nd.notification_id
    WHERE n.user_id = ${userId}
      AND nd.channel = 'email'
      AND nd.status = 'sent'
      AND (nd.sent_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = ${todayVnDate}::date
  `.execute(trx);

  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(`Expected email count row for user ${userId} on ${todayVnDate}`);
  }
  return Number(row.count);
}

async function markDispatched(trx: Transaction<DB>, id: string, now: Date): Promise<void> {
  await trx
    .updateTable("notifications")
    .set({ dispatched_at: now })
    .where("id", "=", id)
    .execute();
}

async function dispatchOne(context: DispatchContext, row: PendingNotificationRow): Promise<void> {
  const { trx, now, todayVnDate, plannedEmailsByUser } = context;
  if (now.getTime() - row.created_at.getTime() > MAX_DISPATCH_AGE_MS) {
    await markDispatched(trx, row.id, now);
    return;
  }

  const settings = await loadSettings(trx, row.user_id);
  const sentToday = await countEmailsSentToday(trx, row.user_id, todayVnDate);
  const plannedInBatch = plannedEmailsByUser.get(row.user_id) ?? 0;
  const type = notificationTypeSchema.parse(row.type);

  const plan = planDeliveries({
    notification: { type, createdAt: row.created_at },
    settings,
    emailsSentToday: sentToday + plannedInBatch,
    now,
  });

  if (plan.deliveries.length > 0) {
    await trx
      .insertInto("notification_deliveries")
      .values(
        plan.deliveries.map((delivery) => ({
          notification_id: row.id,
          channel: delivery.channel,
          status: "pending",
          scheduled_at: delivery.scheduledAt,
          created_at: now,
        })),
      )
      .onConflict((oc) => oc.columns(["notification_id", "channel"]).doNothing())
      .execute();

    if (plan.deliveries.some((delivery) => delivery.channel === "email")) {
      plannedEmailsByUser.set(row.user_id, plannedInBatch + 1);
    }
  }

  if (plan.emailLimitReached) {
    await insertNotification(trx, {
      userId: row.user_id,
      type: "email_limit_reached",
      payload: { date: todayVnDate, limit: EMAIL_DAILY_CAP },
      dedupeKey: `email-limit:${todayVnDate}`,
      createdAt: now,
    });
  }

  await markDispatched(trx, row.id, now);
}

/** Claims a batch of undispatched notifications using FOR UPDATE SKIP LOCKED and plans their deliveries. */
export async function dispatchPending(
  deps: NotifierDeps,
  options: { readonly batchSize: number },
): Promise<number> {
  const now = deps.now();
  const todayVnDate = formatVnDate(now);

  return deps.db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom("notifications")
      .select(["id", "user_id", "type", "created_at"])
      .where("dispatched_at", "is", null)
      .orderBy("created_at", "asc")
      .limit(options.batchSize)
      .forUpdate()
      .skipLocked()
      .execute();

    const context: DispatchContext = {
      trx,
      now,
      todayVnDate,
      plannedEmailsByUser: new Map<string, number>(),
    };

    for (const row of rows) {
      await dispatchOne(context, row);
    }

    return rows.length;
  });
}

function sleepUntilAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Runs dispatchPending (and sendDue when configured) on a fixed polling interval until AbortSignal fires. */
export async function startNotifierLoop(
  deps: NotifierLoopDeps,
  options: NotifierLoopOptions,
): Promise<void> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  while (!options.signal.aborted) {
    try {
      const dispatched = await dispatchPending(deps, { batchSize });
      if (dispatched > 0) {
        deps.log.debug({ dispatched }, "notifier dispatched batch");
      }
      if (deps.sender !== undefined) {
        const sent = await sendDue(deps.sender, { batchSize });
        if (sent > 0) {
          deps.log.debug({ sent }, "notifier sent batch");
        }
      }
    } catch (error) {
      deps.log.error({ err: error }, "notifier tick failed");
    }
    await sleepUntilAbort(options.pollMs, options.signal);
  }
}
