import { z } from "zod";

export const DEFAULT_NOTIFICATIONS_LIMIT = 20;
export const MAX_NOTIFICATIONS_LIMIT = 100;

export const NOTIFICATION_TYPES = [
  "alert_fired",
  "alert_expired",
  "alert_disabled",
  "order_filled",
  "conditional_triggered",
  "conditional_rejected",
  "margin_warning",
  "margin_liquidation",
  "futures_settled",
  "email_limit_reached",
  "screen_changed",
  "backtest_done",
  "calendar_event",
  "market_degraded",
  "blog_moderated",
  "blog_comment",
  "blog_reply",
] as const;

export const NOTIFICATION_CATEGORIES = [
  "alerts",
  "orders",
  "margin",
  "expiry",
  "system",
  "calendar",
] as const;

export const NOTIFICATION_CHANNELS = ["email", "telegram", "push"] as const;

export const notificationTypeSchema = z
  .enum(NOTIFICATION_TYPES)
  .meta({ title: "NotificationType" });
export const notificationCategorySchema = z.enum(NOTIFICATION_CATEGORIES);
export const notificationChannelSchema = z.enum(NOTIFICATION_CHANNELS);

export type NotificationType = z.infer<typeof notificationTypeSchema>;
export type NotificationCategory = z.infer<typeof notificationCategorySchema>;
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;

export const CATEGORY_OF: Readonly<Record<NotificationType, NotificationCategory>> = {
  alert_fired: "alerts",
  alert_expired: "alerts",
  alert_disabled: "alerts",
  order_filled: "orders",
  conditional_triggered: "orders",
  conditional_rejected: "orders",
  margin_warning: "margin",
  margin_liquidation: "margin",
  futures_settled: "expiry",
  email_limit_reached: "system",
  screen_changed: "alerts",
  backtest_done: "system",
  calendar_event: "calendar",
  // BR-176: tells holders of pending US orders that the market stopped taking new ones.
  market_degraded: "orders",
  blog_moderated: "system",
  blog_comment: "system",
  blog_reply: "system",
};

/** BR-213: shown in the app only, whatever the user's channel preferences say. */
export const IN_APP_ONLY_TYPES: ReadonlySet<NotificationType> = new Set(["blog_moderated", "blog_comment", "blog_reply"]);

const QUIET_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const quietHoursSchema = z.strictObject({
  enabled: z.boolean(),
  start: z.string().regex(QUIET_TIME_PATTERN),
  end: z.string().regex(QUIET_TIME_PATTERN),
});

const notificationPreferencesSchema = z.record(
  notificationCategorySchema,
  z.record(notificationChannelSchema, z.boolean()),
);

export const notificationSettingsSchema = z.object({
  quiet: quietHoursSchema,
  channels: z.object({
    email: z.object({
      connected: z.boolean(),
      verified: z.boolean(),
    }),
    telegram: z.object({
      connected: z.boolean(),
      available: z.boolean().optional(),
    }),
    push: z.object({
      connected: z.boolean(),
      available: z.boolean().optional(),
    }),
  }),
  preferences: notificationPreferencesSchema,
});

export const notificationSettingsUpdateSchema = z.strictObject({
  quiet: quietHoursSchema,
  preferences: notificationPreferencesSchema,
});

export const telegramLinkResponseSchema = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime(),
});

export const pushKeyResponseSchema = z.object({
  publicKey: z.string().min(1),
});

const httpsUrlSchema = z.url({ protocol: /^https$/ });

export const pushSubscribeRequestSchema = z.object({
  endpoint: httpsUrlSchema,
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

export const pushUnsubscribeRequestSchema = z.object({
  endpoint: httpsUrlSchema.optional(),
});

export const unreadCountSchema = z.object({
  count: z.number().int().min(0),
});

export const notificationSchema = z.object({
  id: z.uuid(),
  type: notificationTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
});

export const notificationListSchema = z.object({
  items: z.array(notificationSchema),
  nextCursor: z.string().nullable(),
});

export const notificationsQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_NOTIFICATIONS_LIMIT)
    .default(DEFAULT_NOTIFICATIONS_LIMIT),
});

export type Notification = z.infer<typeof notificationSchema>;
export type NotificationList = z.infer<typeof notificationListSchema>;
export type NotificationsQuery = z.infer<typeof notificationsQuerySchema>;
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;
export type NotificationSettingsUpdate = z.infer<typeof notificationSettingsUpdateSchema>;
export type TelegramLinkResponse = z.infer<typeof telegramLinkResponseSchema>;
export type PushKeyResponse = z.infer<typeof pushKeyResponseSchema>;
export type PushSubscribeRequest = z.infer<typeof pushSubscribeRequestSchema>;
export type PushUnsubscribeRequest = z.infer<typeof pushUnsubscribeRequestSchema>;
export type UnreadCount = z.infer<typeof unreadCountSchema>;
