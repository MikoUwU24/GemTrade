import {
  type NotificationCategory,
  notificationListSchema,
  notificationSettingsSchema,
  notificationSettingsUpdateSchema,
  notificationsQuerySchema,
  problemSchema,
  pushKeyResponseSchema,
  pushSubscribeRequestSchema,
  pushUnsubscribeRequestSchema,
  telegramLinkResponseSchema,
  unreadCountSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  ChannelUnavailableError,
  countUnread,
  createTelegramLink,
  deletePushSubscription,
  disableEmailCategory,
  listNotifications,
  loadSettings,
  markAllRead,
  markRead,
  type NotificationCursor,
  savePushSubscription,
  saveSettings,
  unlinkTelegramChat,
  verifyUnsubscribe,
} from "@gemtrade/notification-store";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";

export interface NotificationsRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
  readonly notifyLinkSecret: string;
  readonly telegramBotUsername?: string;
  readonly vapidPublicKey?: string;
}

type NotificationsApp = Parameters<FastifyPluginAsyncZod<NotificationsRoutesOptions>>[0];

const HTTP = {
  ok: 200,
  created: 201,
  noContent: 204,
  badRequest: 400,
  notFound: 404,
  unprocessable: 422,
} as const;

const CURSOR_PARTS = 2;
const HTML_CONTENT_TYPE = "text/html; charset=utf-8";

const cursorTimestampSchema = z.iso.datetime();
const cursorIdSchema = z.uuid();
const idParamsSchema = z.object({ id: z.uuid() });
const readAllResponseSchema = z.object({ updated: z.number().int().min(0) });
const unsubscribeQuerySchema = z.object({ token: z.string().min(1) });

const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};

const CATEGORY_LABEL_VI: Readonly<Record<NotificationCategory, string>> = {
  alerts: "Cảnh báo giá",
  orders: "Khớp lệnh",
  margin: "Ký quỹ",
  expiry: "Đáo hạn",
  system: "Hệ thống",
  calendar: "Lịch sự kiện",
};

function parseNotificationCursor(raw: string): NotificationCursor {
  const parts = raw.split("|");
  if (parts.length !== CURSOR_PARTS) {
    throw new ProblemError(
      HTTP.badRequest,
      "VALIDATION_FAILED",
      "Invalid cursor: expected '<ISO-8601 datetime>|<uuid>'.",
    );
  }
  const timestamp = cursorTimestampSchema.safeParse(parts[0]);
  const id = cursorIdSchema.safeParse(parts[1]);
  if (!timestamp.success || !id.success) {
    throw new ProblemError(
      HTTP.badRequest,
      "VALIDATION_FAILED",
      "Invalid cursor: expected '<ISO-8601 datetime>|<uuid>'.",
    );
  }
  return { createdAt: new Date(timestamp.data), id: id.data };
}

function renderUnsubscribeHtml(category: NotificationCategory): string {
  const label = CATEGORY_LABEL_VI[category];
  return [
    "<!doctype html>",
    '<html lang="vi">',
    '<head><meta charset="utf-8"><title>Huỷ nhận email — GemTrade</title></head>',
    "<body>",
    "<h1>Đã tắt thông báo qua email</h1>",
    `<p>GemTrade đã tắt thông báo email cho nhóm <strong>${label}</strong>.</p>`,
    "<p>Bạn có thể bật lại bất cứ lúc nào trong phần Cài đặt thông báo trên GemTrade.</p>",
    "</body>",
    "</html>",
  ].join("");
}

function registerInboxRoutes(app: NotificationsApp, options: NotificationsRoutesOptions): void {
  app.get(
    "/notifications",
    {
      schema: {
        summary: "List the caller's notifications, newest first",
        querystring: notificationsQuerySchema,
        response: { [HTTP.ok]: notificationListSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const cursor =
        request.query.cursor === undefined
          ? undefined
          : parseNotificationCursor(request.query.cursor);
      return listNotifications(options.db, {
        userId,
        limit: request.query.limit,
        ...(cursor === undefined ? {} : { cursor }),
      });
    },
  );

  app.get(
    "/notifications/unread-count",
    {
      schema: {
        summary: "Count the caller's unread notifications",
        response: { [HTTP.ok]: unreadCountSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const count = await countUnread(options.db, userId);
      return { count };
    },
  );
}

function registerReadMutationRoutes(app: NotificationsApp, options: NotificationsRoutesOptions): void {
  app.post(
    "/notifications/:id/read",
    {
      schema: {
        summary: "Mark a single notification as read",
        params: idParamsSchema,
        response: { [HTTP.noContent]: z.undefined(), [HTTP.notFound]: problemSchema, ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const marked = await markRead(options.db, {
        userId,
        id: request.params.id,
        now: options.clock(),
      });
      if (!marked) {
        throw new ProblemError(HTTP.notFound, "NOT_FOUND", `Notification ${request.params.id} not found.`);
      }
      return reply.code(HTTP.noContent).send();
    },
  );

  app.post(
    "/notifications/read-all",
    {
      schema: {
        summary: "Mark all unread notifications of the caller as read",
        response: { [HTTP.ok]: readAllResponseSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const updated = await markAllRead(options.db, { userId, now: options.clock() });
      return { updated };
    },
  );
}

function registerSettingsRoutes(app: NotificationsApp, options: NotificationsRoutesOptions): void {
  app.get(
    "/notification-settings",
    {
      schema: {
        summary: "Load notification settings merged with Ruling 2 defaults",
        response: { [HTTP.ok]: notificationSettingsSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      return loadSettings(options.db, userId, {
        telegramAvailable: options.telegramBotUsername !== undefined,
        pushAvailable: options.vapidPublicKey !== undefined,
      });
    },
  );

  app.put(
    "/notification-settings",
    {
      schema: {
        summary: "Update quiet hours and notification channel preferences",
        body: notificationSettingsUpdateSchema,
        response: { [HTTP.ok]: notificationSettingsSchema, [HTTP.unprocessable]: problemSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      try {
        return await saveSettings(options.db, {
          userId,
          update: request.body,
          now: options.clock(),
          availability: {
            telegramAvailable: options.telegramBotUsername !== undefined,
            pushAvailable: options.vapidPublicKey !== undefined,
          },
        });
      } catch (error) {
        if (error instanceof ChannelUnavailableError) {
          throw new ProblemError(HTTP.unprocessable, "VALIDATION_FAILED", error.message);
        }
        throw error;
      }
    },
  );
}

function registerUnsubscribeRoute(app: NotificationsApp, options: NotificationsRoutesOptions): void {
  app.get(
    "/notifications/unsubscribe",
    {
      schema: {
        summary: "Public one-click email unsubscribe for a notification category",
        querystring: unsubscribeQuerySchema,
        response: { [HTTP.ok]: z.string(), [HTTP.badRequest]: problemSchema, 500: problemSchema },
      },
    },
    async (request, reply) => {
      const payload = verifyUnsubscribe(options.notifyLinkSecret, request.query.token);
      if (payload === null) {
        throw new ProblemError(
          HTTP.badRequest,
          "TOKEN_INVALID",
          "Invalid or tampered unsubscribe token.",
        );
      }
      await disableEmailCategory(options.db, payload);
      return reply.code(HTTP.ok).type(HTML_CONTENT_TYPE).send(renderUnsubscribeHtml(payload.category));
    },
  );
}

function registerTelegramRoutes(app: NotificationsApp, options: NotificationsRoutesOptions): void {
  app.post(
    "/notification-channels/telegram/link",
    {
      schema: {
        summary: "Create a one-time Telegram bot link expiring in 10 minutes",
        response: {
          [HTTP.created]: telegramLinkResponseSchema,
          [HTTP.unprocessable]: problemSchema,
          ...PROBLEMS,
        },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const botUsername = options.telegramBotUsername;
      if (botUsername === undefined) {
        throw new ProblemError(
          HTTP.unprocessable,
          "VALIDATION_FAILED",
          "Telegram notifications are not enabled on this server.",
        );
      }
      const link = await createTelegramLink(options.db, { userId, now: options.clock() });
      return reply.code(HTTP.created).send({
        url: `https://t.me/${botUsername}?start=${link.code}`,
        expiresAt: link.expiresAt,
      });
    },
  );

  app.delete(
    "/notification-channels/telegram",
    {
      schema: {
        summary: "Unlink the caller's Telegram chat",
        response: { [HTTP.noContent]: z.undefined(), ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      await unlinkTelegramChat(options.db, userId);
      return reply.code(HTTP.noContent).send();
    },
  );
}

function registerPushKeyRoute(app: NotificationsApp, options: NotificationsRoutesOptions): void {
  app.get(
    "/notification-channels/push/key",
    {
      schema: {
        summary: "Return the server's VAPID public key for Web Push subscriptions",
        response: {
          [HTTP.ok]: pushKeyResponseSchema,
          [HTTP.unprocessable]: problemSchema,
          ...PROBLEMS,
        },
      },
    },
    async (request) => {
      requireAuth(request);
      const publicKey = options.vapidPublicKey;
      if (publicKey === undefined) {
        throw new ProblemError(
          HTTP.unprocessable,
          "VALIDATION_FAILED",
          "Web Push notifications are not enabled on this server.",
        );
      }
      return { publicKey };
    },
  );
}

function registerPushSubscriptionRoutes(
  app: NotificationsApp,
  options: NotificationsRoutesOptions,
): void {
  app.post(
    "/notification-channels/push",
    {
      schema: {
        summary: "Save or update a browser Web Push subscription for the caller",
        body: pushSubscribeRequestSchema,
        response: { [HTTP.noContent]: z.undefined(), ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      await savePushSubscription(options.db, {
        userId,
        endpoint: request.body.endpoint,
        p256dh: request.body.keys.p256dh,
        auth: request.body.keys.auth,
        now: options.clock(),
      });
      return reply.code(HTTP.noContent).send();
    },
  );

  app.delete(
    "/notification-channels/push",
    {
      schema: {
        summary: "Delete one or all Web Push subscriptions for the caller",
        body: pushUnsubscribeRequestSchema.nullish(),
        response: { [HTTP.noContent]: z.undefined(), ...PROBLEMS },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const endpoint = request.body?.endpoint;
      await deletePushSubscription(options.db, {
        userId,
        ...(endpoint === undefined ? {} : { endpoint }),
      });
      return reply.code(HTTP.noContent).send();
    },
  );
}

export const notificationsRoutes: FastifyPluginAsyncZod<NotificationsRoutesOptions> = async (
  app,
  options,
) => {
  await app.register(async (verifiedApp) => {
    verifiedApp.addHook("preValidation", requireVerifiedUser);
    registerInboxRoutes(verifiedApp, options);
    registerReadMutationRoutes(verifiedApp, options);
  });

  registerSettingsRoutes(app, options);
  registerTelegramRoutes(app, options);
  registerPushKeyRoute(app, options);
  registerPushSubscriptionRoutes(app, options);
  registerUnsubscribeRoute(app, options);
};
