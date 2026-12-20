import { randomUUID } from "node:crypto";

import {
  CATEGORY_OF,
  type Notification,
  type NotificationCategory,
  type NotificationChannel,
  notificationChannelSchema,
  type NotificationType,
  notificationTypeSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Mailer } from "@gemtrade/mailer";
import { isDefaultOffCategory, signUnsubscribe } from "@gemtrade/notification-store";
import { type Kysely, sql, type Transaction } from "kysely";

import type { WorkerLogger } from "../publish.js";
import { renderDigest, type RenderedMessage, renderNotification } from "./email-templates.js";

export interface DeliveryTarget {
  readonly userId: string;
  readonly email: string;
  readonly category: NotificationCategory;
  readonly telegramChatId?: number | null;
  readonly url?: string;
}

export type SendResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly permanent: boolean; readonly error: string };

export interface ChannelSender {
  readonly channel: NotificationChannel;
  send(target: DeliveryTarget, message: RenderedMessage): Promise<SendResult>;
}

export interface SenderDeps {
  readonly db: Kysely<DB>;
  readonly now: () => Date;
  readonly log: WorkerLogger;
  readonly senders: ReadonlyMap<NotificationChannel, ChannelSender>;
  readonly appOrigin: string;
  readonly notifyLinkSecret: string;
  readonly onDeliveryResult?: (outcome: {
    readonly channel: NotificationChannel;
    readonly result: "sent" | "failed";
  }) => void;
}

interface RawClaimedRow {
  readonly delivery_id: string;
  readonly notification_id: string;
  readonly channel: string;
  readonly attempts: number;
  readonly scheduled_at: Date;
  readonly delivery_created_at: Date;
  readonly user_id: string;
  readonly type: string;
  readonly payload: unknown;
  readonly notification_created_at: Date;
  readonly read_at: Date | null;
  readonly email: string;
  readonly telegram_chat_id: number | null;
}

interface ClaimedDelivery {
  readonly deliveryId: string;
  readonly channel: NotificationChannel;
  readonly attempts: number;
  readonly originalScheduledAt: Date;
  readonly deliveryCreatedAt: Date;
  readonly userId: string;
  readonly email: string;
  readonly telegramChatId: number | null;
  readonly notificationCreatedAt: Date;
  readonly notification: Notification;
}

interface SendUnit {
  readonly rows: readonly ClaimedDelivery[];
  readonly isDigest: boolean;
}

const MS_PER_SECOND = 1_000;
const SECONDS_PER_MINUTE = 60;
const MS_PER_MINUTE = SECONDS_PER_MINUTE * MS_PER_SECOND;
const STALE_SENDING_MINUTES = 5;
const STALE_SENDING_MS = STALE_SENDING_MINUTES * MS_PER_MINUTE;
const EMAIL_NORMAL_DELAY_MS = MS_PER_MINUTE;
const SINGLE_DELIVERY = 1;
const SMTP_PERMANENT_MIN = 500;
const SMTP_PERMANENT_MAX = 600;
const BURST_WINDOW_MINUTES = 5;
const BURST_WINDOW_MS = BURST_WINDOW_MINUTES * MS_PER_MINUTE;
const BURST_DIGEST_THRESHOLD = 3;
const BACKOFF_FIRST_MIN = 1;
const BACKOFF_SECOND_MIN = 2;
const BACKOFF_THIRD_MIN = 5;
const BACKOFF_FOURTH_MIN = 15;
const BACKOFF_FIFTH_MIN = 30;
const RETRY_BACKOFF_MINUTES = [
  BACKOFF_FIRST_MIN,
  BACKOFF_SECOND_MIN,
  BACKOFF_THIRD_MIN,
  BACKOFF_FOURTH_MIN,
  BACKOFF_FIFTH_MIN,
] as const;
const MAX_RETRY_ATTEMPTS = RETRY_BACKOFF_MINUTES.length;
const FIRST_ATTEMPT = 0;

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPermanentSmtpError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("responseCode" in error)) {
    return false;
  }
  const code = (error as { readonly responseCode: unknown }).responseCode;
  return typeof code === "number" && code >= SMTP_PERMANENT_MIN && code < SMTP_PERMANENT_MAX;
}

/** Wraps a Mailer as a ChannelSender for the email notification channel. */
export function createEmailChannelSender(mailer: Mailer): ChannelSender {
  return {
    channel: "email",
    async send(target: DeliveryTarget, message: RenderedMessage): Promise<SendResult> {
      try {
        await mailer.send({
          to: target.email,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          permanent: isPermanentSmtpError(error),
          error: formatError(error),
        };
      }
    },
  };
}

function toPayloadRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function mapClaimedRow(row: RawClaimedRow): ClaimedDelivery {
  const createdAt = new Date(row.notification_created_at);
  const notification: Notification = {
    id: row.notification_id,
    type: notificationTypeSchema.parse(row.type),
    payload: toPayloadRecord(row.payload),
    createdAt: createdAt.toISOString(),
    readAt: row.read_at === null ? null : new Date(row.read_at).toISOString(),
  };
  return {
    deliveryId: row.delivery_id,
    channel: notificationChannelSchema.parse(row.channel),
    attempts: row.attempts,
    originalScheduledAt: new Date(row.scheduled_at),
    deliveryCreatedAt: new Date(row.delivery_created_at),
    userId: row.user_id,
    email: row.email,
    telegramChatId: row.telegram_chat_id,
    notificationCreatedAt: createdAt,
    notification,
  };
}

async function recoverStaleSending(db: Kysely<DB>, now: Date): Promise<void> {
  const staleCutoff = new Date(now.getTime() - STALE_SENDING_MS);
  await db
    .updateTable("notification_deliveries")
    .set({ status: "pending" })
    .where("status", "=", "sending")
    .where("scheduled_at", "<=", staleCutoff)
    .execute();
}

interface PreferenceOverrides {
  readonly disabled: ReadonlySet<string>;
  readonly enabled: ReadonlySet<string>;
}

async function loadPreferenceOverrides(
  trx: Transaction<DB>,
  userIds: readonly string[],
): Promise<PreferenceOverrides> {
  const rows = await trx
    .selectFrom("notification_preferences")
    .select(["user_id", "category", "channel", "enabled"])
    .where("user_id", "in", [...new Set(userIds)])
    .execute();
  const keyOf = (row: (typeof rows)[number]) => `${row.user_id}:${row.category}:${row.channel}`;
  return {
    disabled: new Set(rows.filter((row) => !row.enabled).map(keyOf)),
    enabled: new Set(rows.filter((row) => row.enabled).map(keyOf)),
  };
}

/** Re-checked at send time: a default-off category (BR-129) needs a live opt-in row, not only an absent opt-out. */
function isChannelAllowed(item: ClaimedDelivery, overrides: PreferenceOverrides): boolean {
  const category = CATEGORY_OF[item.notification.type];
  const key = `${item.userId}:${category}:${item.channel}`;
  if (overrides.disabled.has(key)) return false;
  return !isDefaultOffCategory(category) || overrides.enabled.has(key);
}

function splitByPreference(
  claimed: readonly ClaimedDelivery[],
  overrides: PreferenceOverrides,
): { readonly toSend: readonly ClaimedDelivery[]; readonly toSkipIds: readonly string[] } {
  const toSend: ClaimedDelivery[] = [];
  const toSkipIds: string[] = [];
  for (const item of claimed) {
    if (isChannelAllowed(item, overrides)) {
      toSend.push(item);
    } else {
      toSkipIds.push(item.deliveryId);
    }
  }
  return { toSend, toSkipIds };
}

async function selectDueDeliveries(
  trx: Transaction<DB>,
  now: Date,
  options: { readonly batchSize: number; readonly channels: readonly NotificationChannel[] },
): Promise<readonly ClaimedDelivery[]> {
  const result = await sql<RawClaimedRow>`
    SELECT
      nd.id AS delivery_id,
      nd.notification_id,
      nd.channel,
      nd.attempts,
      nd.scheduled_at,
      nd.created_at AS delivery_created_at,
      n.user_id,
      n.type,
      n.payload,
      n.created_at AS notification_created_at,
      n.read_at,
      u.email,
      tc.chat_id AS telegram_chat_id
    FROM notification_deliveries nd
    JOIN notifications n ON n.id = nd.notification_id
    JOIN users u ON u.id = n.user_id
    LEFT JOIN telegram_chats tc ON tc.user_id = n.user_id
    WHERE nd.status = 'pending'
      AND nd.scheduled_at <= ${now}
      AND nd.channel IN (${sql.join(options.channels)})
    ORDER BY nd.scheduled_at ASC
    LIMIT ${options.batchSize}
    FOR UPDATE OF nd SKIP LOCKED
  `.execute(trx);
  return result.rows.map(mapClaimedRow);
}

async function claimDueDeliveries(
  db: Kysely<DB>,
  now: Date,
  options: { readonly batchSize: number; readonly channels: readonly NotificationChannel[] },
): Promise<readonly ClaimedDelivery[]> {
  return db.transaction().execute(async (trx) => {
    const claimed = await selectDueDeliveries(trx, now, options);
    if (claimed.length === 0) return [];

    const overrides = await loadPreferenceOverrides(
      trx,
      claimed.map((item) => item.userId),
    );
    const { toSend, toSkipIds } = splitByPreference(claimed, overrides);

    if (toSkipIds.length > 0) {
      await trx
        .updateTable("notification_deliveries")
        .set({ status: "skipped" })
        .where("id", "in", [...toSkipIds])
        .execute();
    }
    if (toSend.length === 0) return [];

    await trx
      .updateTable("notification_deliveries")
      .set({ status: "sending", scheduled_at: now })
      .where("id", "in", toSend.map((item) => item.deliveryId))
      .execute();

    return toSend;
  });
}

function isQuietDeferred(row: ClaimedDelivery): boolean {
  if (row.attempts !== FIRST_ATTEMPT) return false;
  const delayMs = row.originalScheduledAt.getTime() - row.deliveryCreatedAt.getTime();
  if (row.channel === "email") {
    return delayMs !== EMAIL_NORMAL_DELAY_MS;
  }
  return delayMs > 0;
}

function buildEmailUnits(rows: readonly ClaimedDelivery[], now: Date): readonly SendUnit[] {
  const quietDeferred: ClaimedDelivery[] = [];
  const regular: ClaimedDelivery[] = [];

  for (const row of rows) {
    if (isQuietDeferred(row)) {
      quietDeferred.push(row);
    } else {
      regular.push(row);
    }
  }

  const units: SendUnit[] = [];
  if (quietDeferred.length > SINGLE_DELIVERY) {
    units.push({ rows: quietDeferred, isDigest: true });
  } else if (quietDeferred.length === SINGLE_DELIVERY) {
    units.push({ rows: quietDeferred, isDigest: false });
  }

  const burstCutoffMs = now.getTime() - BURST_WINDOW_MS;
  const recentBurst: ClaimedDelivery[] = [];
  const olderRegular: ClaimedDelivery[] = [];
  for (const row of regular) {
    if (row.notificationCreatedAt.getTime() >= burstCutoffMs) {
      recentBurst.push(row);
    } else {
      olderRegular.push(row);
    }
  }

  if (recentBurst.length > BURST_DIGEST_THRESHOLD) {
    units.push({ rows: recentBurst, isDigest: true });
  } else {
    for (const row of recentBurst) {
      units.push({ rows: [row], isDigest: false });
    }
  }

  for (const row of olderRegular) {
    units.push({ rows: [row], isDigest: false });
  }

  return units;
}

function groupClaimed(claimed: readonly ClaimedDelivery[]): Map<string, ClaimedDelivery[]> {
  const grouped = new Map<string, ClaimedDelivery[]>();
  for (const row of claimed) {
    const key = `${row.userId}:${row.channel}`;
    const bucket = grouped.get(key);
    if (bucket === undefined) {
      grouped.set(key, [row]);
    } else {
      bucket.push(row);
    }
  }
  return grouped;
}

function buildNonEmailUnits(rows: readonly ClaimedDelivery[]): readonly SendUnit[] {
  const quietDeferred: ClaimedDelivery[] = [];
  const regular: ClaimedDelivery[] = [];
  for (const row of rows) {
    if (isQuietDeferred(row)) {
      quietDeferred.push(row);
    } else {
      regular.push(row);
    }
  }
  const units: SendUnit[] = [];
  if (quietDeferred.length > SINGLE_DELIVERY) {
    units.push({ rows: quietDeferred, isDigest: true });
  } else if (quietDeferred.length === SINGLE_DELIVERY) {
    units.push({ rows: quietDeferred, isDigest: false });
  }
  for (const row of regular) {
    units.push({ rows: [row], isDigest: false });
  }
  return units;
}

function buildUnitsForGroup(rows: readonly ClaimedDelivery[], channel: NotificationChannel, now: Date): readonly SendUnit[] {
  if (channel === "email") {
    return buildEmailUnits(rows, now);
  }
  return buildNonEmailUnits(rows);
}

async function markFailedRows(
  db: Kysely<DB>,
  rows: readonly ClaimedDelivery[],
  failure: { readonly permanent: boolean; readonly error: string; readonly now: Date },
): Promise<void> {
  for (const row of rows) {
    const nextAttempts = row.attempts + 1;
    if (failure.permanent || row.attempts >= MAX_RETRY_ATTEMPTS) {
      await db
        .updateTable("notification_deliveries")
        .set({ status: "dead", attempts: nextAttempts, error: failure.error })
        .where("id", "=", row.deliveryId)
        .execute();
      continue;
    }
    const backoffMinutes = RETRY_BACKOFF_MINUTES[nextAttempts - 1];
    if (backoffMinutes === undefined) {
      throw new Error(`Missing retry backoff schedule for attempt ${String(nextAttempts)}`);
    }
    const nextScheduledAt = new Date(failure.now.getTime() + backoffMinutes * MS_PER_MINUTE);
    await db
      .updateTable("notification_deliveries")
      .set({
        status: "pending",
        attempts: nextAttempts,
        scheduled_at: nextScheduledAt,
        error: failure.error,
      })
      .where("id", "=", row.deliveryId)
      .execute();
  }
}

async function invokeSender(
  sender: ChannelSender,
  target: DeliveryTarget,
  message: RenderedMessage,
): Promise<SendResult> {
  try {
    return await sender.send(target, message);
  } catch (error) {
    return { ok: false, permanent: false, error: formatError(error) };
  }
}

function readPayloadSymbol(payload: Readonly<Record<string, unknown>>): string | null {
  const value = payload["symbol"];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const NOTIFICATION_PATH: Readonly<Record<NotificationType, string>> = {
  alert_fired: "/notifications",
  alert_expired: "/notifications",
  alert_disabled: "/notifications",
  order_filled: "/trade",
  market_degraded: "/trade",
  conditional_triggered: "/trade",
  conditional_rejected: "/trade",
  margin_warning: "/trade",
  margin_liquidation: "/trade",
  futures_settled: "/trade",
  email_limit_reached: "/notifications",
  screen_changed: "/screener",
  backtest_done: "/backtest",
  calendar_event: "/calendar",
  blog_moderated: "/my-posts",
  blog_comment: "/blog",
  blog_reply: "/blog",
};

const ALERT_TYPES: ReadonlySet<NotificationType> = new Set(["alert_fired", "alert_expired", "alert_disabled"]);

function resolveNotificationUrl(notification: Notification, appOrigin: string): string {
  const symbol = ALERT_TYPES.has(notification.type) ? readPayloadSymbol(notification.payload) : null;
  return symbol === null
    ? `${appOrigin}${NOTIFICATION_PATH[notification.type]}`
    : `${appOrigin}/symbol/${encodeURIComponent(symbol)}`;
}

function buildSendMessage(
  deps: SenderDeps,
  unit: SendUnit,
  first: ClaimedDelivery,
): { readonly target: DeliveryTarget; readonly message: RenderedMessage } {
  const category = CATEGORY_OF[first.notification.type];
  const token = signUnsubscribe(deps.notifyLinkSecret, { userId: first.userId, category });
  const links = {
    appOrigin: deps.appOrigin,
    unsubscribeUrl: `${deps.appOrigin}/api/v1/notifications/unsubscribe?token=${token}`,
  };
  const notifications = unit.rows.map((row) => row.notification);
  const message = unit.isDigest
    ? renderDigest(notifications, links)
    : renderNotification(first.notification, links);
  return {
    target: {
      userId: first.userId,
      email: first.email,
      category,
      telegramChatId: first.telegramChatId,
      url: resolveNotificationUrl(first.notification, deps.appOrigin),
    },
    message,
  };
}

async function deliverUnit(
  deps: SenderDeps,
  unit: SendUnit,
  now: Date,
): Promise<void> {
  const first = unit.rows[0];
  if (first === undefined) return;

  const sender = deps.senders.get(first.channel);
  if (sender === undefined) {
    deps.log.warn({ channel: first.channel, userId: first.userId }, "no channel sender registered");
    return;
  }

  const { target, message } = buildSendMessage(deps, unit, first);
  const result = await invokeSender(sender, target, message);

  if (result.ok) {
    const digestId = unit.isDigest ? randomUUID() : null;
    await deps.db
      .updateTable("notification_deliveries")
      .set({ status: "sent", sent_at: now, digest_id: digestId, error: null })
      .where("id", "in", unit.rows.map((row) => row.deliveryId))
      .execute();
    deps.onDeliveryResult?.({ channel: first.channel, result: "sent" });
    return;
  }

  await markFailedRows(deps.db, unit.rows, {
    permanent: result.permanent,
    error: result.error,
    now,
  });
  deps.onDeliveryResult?.({ channel: first.channel, result: "failed" });
}

/** Recovers stale sending deliveries, claims due pending deliveries, groups digests, and sends them. */
export async function sendDue(
  deps: SenderDeps,
  options: { readonly batchSize: number },
): Promise<number> {
  const now = deps.now();
  await recoverStaleSending(deps.db, now);

  const channels = [...deps.senders.keys()];
  if (channels.length === 0) return 0;

  const claimed = await claimDueDeliveries(deps.db, now, {
    batchSize: options.batchSize,
    channels,
  });
  if (claimed.length === 0) return 0;

  const grouped = groupClaimed(claimed);
  for (const rows of grouped.values()) {
    const first = rows[0];
    if (first === undefined) continue;
    const units = buildUnitsForGroup(rows, first.channel, now);
    for (const unit of units) {
      await deliverUnit(deps, unit, now);
    }
  }

  return claimed.length;
}
