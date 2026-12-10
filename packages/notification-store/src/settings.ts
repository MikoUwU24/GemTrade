import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationSettings,
  type NotificationSettingsUpdate,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely, Transaction } from "kysely";

export interface LoadSettingsOptions {
  readonly telegramAvailable?: boolean;
  readonly pushAvailable?: boolean;
}

export interface SaveSettingsInput {
  readonly userId: string;
  readonly update: NotificationSettingsUpdate;
  readonly now?: Date;
  readonly availability?: LoadSettingsOptions;
}

export interface DisableEmailCategoryInput {
  readonly userId: string;
  readonly category: NotificationCategory;
}

export type ChannelUnavailableReason = "email_unverified" | "not_connected";

/** Thrown when a user attempts to enable a channel that is not connected or not verified. */
export class ChannelUnavailableError extends Error {
  constructor(
    readonly channel: NotificationChannel,
    readonly reason: ChannelUnavailableReason,
  ) {
    const detail =
      reason === "email_unverified"
        ? "Cannot enable email notifications before verifying the account email."
        : `Cannot enable ${channel} notifications before connecting ${channel}.`;
    super(detail);
    this.name = "ChannelUnavailableError";
  }
}

type DatabaseExecutor = Kysely<DB> | Transaction<DB>;
type ChannelStates = NotificationSettings["channels"];
type PreferencesMap = NotificationSettings["preferences"];

const DEFAULT_QUIET = { enabled: true, start: "22:00", end: "07:00" } as const;
const HH_MM_LENGTH = 5;

function normalizeTime(raw: string): string {
  return raw.slice(0, HH_MM_LENGTH);
}

/** BR-129: categories a user must opt into on every channel, even a connected one. */
const DEFAULT_OFF_CATEGORIES: ReadonlySet<NotificationCategory> = new Set<NotificationCategory>(["calendar"]);

/** True when external channels stay off for this category unless the user stored an opt-in row. */
export function isDefaultOffCategory(category: NotificationCategory): boolean {
  return DEFAULT_OFF_CATEGORIES.has(category);
}

function defaultEnabledForChannel(
  channels: ChannelStates,
  category: NotificationCategory,
  channel: NotificationChannel,
): boolean {
  if (isDefaultOffCategory(category)) return false;
  switch (channel) {
    case "email":
      return channels.email.verified;
    case "telegram":
      return channels.telegram.connected;
    case "push":
      return channels.push.connected;
  }
}

async function loadChannelStates(
  db: DatabaseExecutor,
  userId: string,
  options?: LoadSettingsOptions,
): Promise<ChannelStates> {
  const [user, telegram, push] = await Promise.all([
    db
      .selectFrom("users")
      .select("email_verified_at")
      .where("id", "=", userId)
      .executeTakeFirst(),
    db
      .selectFrom("telegram_chats")
      .select("user_id")
      .where("user_id", "=", userId)
      .executeTakeFirst(),
    db
      .selectFrom("push_subscriptions")
      .select("id")
      .where("user_id", "=", userId)
      .limit(1)
      .executeTakeFirst(),
  ]);

  if (user === undefined) {
    throw new Error(`User ${userId} not found when loading notification settings.`);
  }

  return {
    email: { connected: true, verified: user.email_verified_at !== null },
    telegram: {
      connected: telegram !== undefined,
      ...(options?.telegramAvailable === undefined ? {} : { available: options.telegramAvailable }),
    },
    push: {
      connected: push !== undefined,
      ...(options?.pushAvailable === undefined ? {} : { available: options.pushAvailable }),
    },
  };
}

function buildPreferencesMap(
  channels: ChannelStates,
  overrides: ReadonlyArray<{ readonly category: string; readonly channel: string; readonly enabled: boolean }>,
): PreferencesMap {
  const overrideLookup = new Map<string, boolean>();
  for (const row of overrides) {
    overrideLookup.set(`${row.category}:${row.channel}`, row.enabled);
  }

  const preferences = {} as Record<NotificationCategory, Record<NotificationChannel, boolean>>;
  for (const category of NOTIFICATION_CATEGORIES) {
    const channelMap = {} as Record<NotificationChannel, boolean>;
    for (const channel of NOTIFICATION_CHANNELS) {
      const override = overrideLookup.get(`${category}:${channel}`);
      channelMap[channel] = override ?? defaultEnabledForChannel(channels, category, channel);
    }
    preferences[category] = channelMap;
  }
  return preferences;
}

function assertChannelsAvailable(channels: ChannelStates, preferences: PreferencesMap): void {
  for (const category of NOTIFICATION_CATEGORIES) {
    const row = preferences[category];
    for (const channel of NOTIFICATION_CHANNELS) {
      if (!row[channel]) continue;
      if (channel === "email" && !channels.email.verified) {
        throw new ChannelUnavailableError("email", "email_unverified");
      }
      if (channel === "telegram" && !channels.telegram.connected) {
        throw new ChannelUnavailableError("telegram", "not_connected");
      }
      if (channel === "push" && !channels.push.connected) {
        throw new ChannelUnavailableError("push", "not_connected");
      }
    }
  }
}

function collectOverrideRows(
  userId: string,
  channels: ChannelStates,
  preferences: PreferencesMap,
): Array<{ user_id: string; category: NotificationCategory; channel: NotificationChannel; enabled: boolean }> {
  const rows: Array<{
    user_id: string;
    category: NotificationCategory;
    channel: NotificationChannel;
    enabled: boolean;
  }> = [];

  for (const category of NOTIFICATION_CATEGORIES) {
    for (const channel of NOTIFICATION_CHANNELS) {
      const desired = preferences[category][channel];
      if (desired !== defaultEnabledForChannel(channels, category, channel)) {
        rows.push({ user_id: userId, category, channel, enabled: desired });
      }
    }
  }
  return rows;
}

/** Loads notification settings for a user, merging stored overrides with Ruling 2 defaults. */
export async function loadSettings(
  db: Kysely<DB>,
  userId: string,
  options?: LoadSettingsOptions,
): Promise<NotificationSettings> {
  const [channels, settingsRow, overrideRows] = await Promise.all([
    loadChannelStates(db, userId, options),
    db
      .selectFrom("notification_settings")
      .select(["quiet_enabled", "quiet_start", "quiet_end"])
      .where("user_id", "=", userId)
      .executeTakeFirst(),
    db
      .selectFrom("notification_preferences")
      .select(["category", "channel", "enabled"])
      .where("user_id", "=", userId)
      .execute(),
  ]);

  const quiet =
    settingsRow === undefined
      ? { ...DEFAULT_QUIET }
      : {
          enabled: settingsRow.quiet_enabled,
          start: normalizeTime(settingsRow.quiet_start),
          end: normalizeTime(settingsRow.quiet_end),
        };

  return {
    quiet,
    channels,
    preferences: buildPreferencesMap(channels, overrideRows),
  };
}

/** Validates channel availability, persists quiet hours and preference overrides, and returns the updated settings. */
export async function saveSettings(
  db: Kysely<DB>,
  input: SaveSettingsInput,
): Promise<NotificationSettings> {
  const now = input.now ?? new Date();

  return db.transaction().execute(async (trx) => {
    const channels = await loadChannelStates(trx, input.userId, input.availability);
    assertChannelsAvailable(channels, input.update.preferences);

    await trx
      .insertInto("notification_settings")
      .values({
        user_id: input.userId,
        quiet_enabled: input.update.quiet.enabled,
        quiet_start: input.update.quiet.start,
        quiet_end: input.update.quiet.end,
        updated_at: now,
      })
      .onConflict((oc) =>
        oc.column("user_id").doUpdateSet({
          quiet_enabled: input.update.quiet.enabled,
          quiet_start: input.update.quiet.start,
          quiet_end: input.update.quiet.end,
          updated_at: now,
        }),
      )
      .execute();

    await trx.deleteFrom("notification_preferences").where("user_id", "=", input.userId).execute();

    const overrides = collectOverrideRows(input.userId, channels, input.update.preferences);
    if (overrides.length > 0) {
      await trx.insertInto("notification_preferences").values(overrides).execute();
    }

    return {
      quiet: { ...input.update.quiet },
      channels,
      preferences: buildPreferencesMap(channels, overrides),
    };
  });
}

/** Disables email delivery for a single category by persisting enabled=false in notification_preferences. */
export async function disableEmailCategory(
  db: Kysely<DB>,
  input: DisableEmailCategoryInput,
): Promise<boolean> {
  const user = await db
    .selectFrom("users")
    .select("id")
    .where("id", "=", input.userId)
    .executeTakeFirst();
  if (user === undefined) return false;

  await db
    .insertInto("notification_preferences")
    .values({
      user_id: input.userId,
      category: input.category,
      channel: "email",
      enabled: false,
    })
    .onConflict((oc) =>
      oc.columns(["user_id", "category", "channel"]).doUpdateSet({ enabled: false }),
    )
    .execute();

  return true;
}
