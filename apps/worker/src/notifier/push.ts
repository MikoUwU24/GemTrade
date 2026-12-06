import type { DB } from "@gemtrade/db";
import {
  deletePushSubscriptionById,
  listPushSubscriptions,
  type PushSubscriptionRecord,
} from "@gemtrade/notification-store";
import type { Kysely } from "kysely";
import { sendNotification } from "web-push";

import type { RenderedMessage } from "./email-templates.js";
import type { ChannelSender, DeliveryTarget, SendResult } from "./send.js";

const HTTP_NOT_FOUND = 404;
const HTTP_GONE = 410;
const ZERO_COUNT = 0;

export type PushSendFunction = (
  subscription: PushSubscriptionRecord,
  payloadJson: string,
) => Promise<void>;

export interface WebPushVapidConfig {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
}

export interface PushSenderDeps {
  readonly db: Kysely<DB>;
  readonly sendPush: PushSendFunction;
  readonly appOrigin: string;
}

interface DeliveryOutcomeCounts {
  succeeded: number;
  transientFailures: number;
  lastError: string | null;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readNumericProperty(error: object, key: string): number | null {
  if (!(key in error)) return null;
  const value = (error as Record<string, unknown>)[key];
  return typeof value === "number" ? value : null;
}

function isExpiredSubscriptionError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const statusCode =
    readNumericProperty(error, "statusCode") ?? readNumericProperty(error, "status");
  return statusCode === HTTP_NOT_FOUND || statusCode === HTTP_GONE;
}

function buildPushPayload(
  target: DeliveryTarget,
  message: RenderedMessage,
  appOrigin: string,
): string {
  return JSON.stringify({
    title: message.subject,
    body: message.text,
    url: target.url ?? `${appOrigin}/notifications`,
  });
}

async function sendToSubscription(
  deps: PushSenderDeps,
  subscription: PushSubscriptionRecord,
  payloadJson: string,
): Promise<"sent" | { readonly expired: boolean; readonly error: string }> {
  try {
    await deps.sendPush(subscription, payloadJson);
    return "sent";
  } catch (error) {
    const expired = isExpiredSubscriptionError(error);
    if (expired) {
      await deletePushSubscriptionById(deps.db, subscription.id);
    }
    return { expired, error: formatError(error) };
  }
}

function summarizeOutcomes(counts: DeliveryOutcomeCounts): SendResult {
  if (counts.succeeded > ZERO_COUNT) {
    return { ok: true };
  }
  if (counts.transientFailures === ZERO_COUNT) {
    return {
      ok: false,
      permanent: true,
      error: counts.lastError ?? "All Web Push subscriptions expired",
    };
  }
  return {
    ok: false,
    permanent: false,
    error: counts.lastError ?? "Web Push delivery failed",
  };
}

/** Creates a PushSendFunction backed by the web-push library using per-call VAPID details. */
export function createWebPushSender(vapid: WebPushVapidConfig): PushSendFunction {
  return async (subscription: PushSubscriptionRecord, payloadJson: string): Promise<void> => {
    await sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      payloadJson,
      { vapidDetails: vapid },
    );
  };
}

/** Creates a ChannelSender for Web Push; 404/410 deletes only that subscription (Ruling 6). */
export function createPushChannelSender(deps: PushSenderDeps): ChannelSender {
  return {
    channel: "push",
    async send(target: DeliveryTarget, message: RenderedMessage): Promise<SendResult> {
      const subscriptions = await listPushSubscriptions(deps.db, target.userId);
      if (subscriptions.length === ZERO_COUNT) {
        return { ok: false, permanent: true, error: "No Web Push subscriptions registered" };
      }

      const payloadJson = buildPushPayload(target, message, deps.appOrigin);
      const counts: DeliveryOutcomeCounts = {
        succeeded: ZERO_COUNT,
        transientFailures: ZERO_COUNT,
        lastError: null,
      };

      for (const subscription of subscriptions) {
        const outcome = await sendToSubscription(deps, subscription, payloadJson);
        if (outcome === "sent") {
          counts.succeeded += 1;
        } else {
          counts.lastError = outcome.error;
          if (!outcome.expired) {
            counts.transientFailures += 1;
          }
        }
      }

      return summarizeOutcomes(counts);
    },
  };
}
