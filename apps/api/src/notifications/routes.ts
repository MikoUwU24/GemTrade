import {
  notificationListSchema,
  notificationsQuerySchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { listNotifications, type NotificationCursor } from "@gemtrade/notification-store";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";

export interface NotificationsRoutesOptions {
  readonly db: Kysely<DB>;
}

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const CURSOR_PARTS = 2;

const cursorTimestampSchema = z.iso.datetime();
const cursorIdSchema = z.uuid();

const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};

function parseNotificationCursor(raw: string): NotificationCursor {
  const parts = raw.split("|");
  if (parts.length !== CURSOR_PARTS) {
    throw new ProblemError(
      HTTP_BAD_REQUEST,
      "VALIDATION_FAILED",
      "Invalid cursor: expected '<ISO-8601 datetime>|<uuid>'.",
    );
  }
  const timestamp = cursorTimestampSchema.safeParse(parts[0]);
  const id = cursorIdSchema.safeParse(parts[1]);
  if (!timestamp.success || !id.success) {
    throw new ProblemError(
      HTTP_BAD_REQUEST,
      "VALIDATION_FAILED",
      "Invalid cursor: expected '<ISO-8601 datetime>|<uuid>'.",
    );
  }
  return { createdAt: new Date(timestamp.data), id: id.data };
}

export const notificationsRoutes: FastifyPluginAsyncZod<NotificationsRoutesOptions> = async (
  app,
  options,
) => {
  app.addHook("preValidation", requireVerifiedUser);

  app.get(
    "/notifications",
    {
      schema: {
        summary: "List the caller's notifications, newest first",
        querystring: notificationsQuerySchema,
        response: { [HTTP_OK]: notificationListSchema, ...PROBLEMS },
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
};
