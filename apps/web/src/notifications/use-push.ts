import { pushKeyResponseSchema } from "@gemtrade/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useApi } from "../api/context";

const SETTINGS_QUERY_KEY = ["notification-settings"] as const;
const PUSH_KEY_PATH = "/notification-channels/push/key";
const PUSH_CHANNEL_PATH = "/notification-channels/push";
const SERVICE_WORKER_PATH = "/sw.js";
const BASE64_BLOCK_LENGTH = 4;

/** Converts a URL-safe base64 VAPID public key into a Uint8Array for PushManager.subscribe(). */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const remainder = base64String.length % BASE64_BLOCK_LENGTH;
  const paddingLength = (BASE64_BLOCK_LENGTH - remainder) % BASE64_BLOCK_LENGTH;
  const base64 = `${base64String}${"=".repeat(paddingLength)}`
    .replaceAll("-", "+")
    .replaceAll("_", "/");
  const rawData = globalThis.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const output = new Uint8Array(buffer);
  for (let index = 0; index < rawData.length; index += 1) {
    output[index] = rawData.charCodeAt(index);
  }
  return output;
}

function isWebPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** Error with a localized Vietnamese message produced by the browser Web Push flow. */
export class PushError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PushError";
  }
}

interface ExtractedSubscription {
  readonly endpoint: string;
  readonly keys: {
    readonly p256dh: string;
    readonly auth: string;
  };
}

function extractSubscriptionPayload(subscription: PushSubscription): ExtractedSubscription {
  const json = subscription.toJSON();
  const endpoint = json.endpoint ?? subscription.endpoint;
  const p256dh = json.keys?.["p256dh"];
  const auth = json.keys?.["auth"];
  if (!endpoint || !p256dh || !auth) {
    throw new PushError("Không thể tạo đăng ký Web Push trên trình duyệt này.");
  }
  return { endpoint, keys: { p256dh, auth } };
}

async function subscribeBrowserPush(publicKey: string): Promise<ExtractedSubscription> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new PushError("Trình duyệt đã từ chối quyền thông báo.");
  }
  await navigator.serviceWorker.register(SERVICE_WORKER_PATH);
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    }));
  return extractSubscriptionPayload(subscription);
}

async function unsubscribeBrowserPush(): Promise<string | undefined> {
  if (!("serviceWorker" in navigator)) return undefined;
  const registration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_PATH);
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return undefined;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe();
  return endpoint;
}

export interface UseWebPushResult {
  readonly supported: boolean;
  readonly connecting: boolean;
  readonly error: unknown;
  readonly connectPush: () => Promise<void>;
  readonly disconnectPush: () => Promise<void>;
}

/** Hook managing browser Web Push subscription lifecycle against the GemTrade API. */
export function useWebPush(onChanged?: () => void): UseWebPushResult {
  const api = useApi();
  const queryClient = useQueryClient();
  const supported = isWebPushSupported();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const connectPush = useCallback(async () => {
    setError(null);
    setConnecting(true);
    try {
      const { publicKey } = pushKeyResponseSchema.parse(await api.send("GET", PUSH_KEY_PATH));
      const payload = await subscribeBrowserPush(publicKey);
      await api.send("POST", PUSH_CHANNEL_PATH, { body: payload });
      onChanged?.();
      await queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY });
    } catch (caught) {
      setError(caught);
    } finally {
      setConnecting(false);
    }
  }, [api, onChanged, queryClient]);

  const disconnectPush = useCallback(async () => {
    setError(null);
    setConnecting(true);
    try {
      const endpoint = await unsubscribeBrowserPush();
      await api.send(
        "DELETE",
        PUSH_CHANNEL_PATH,
        endpoint === undefined ? undefined : { body: { endpoint } },
      );
      onChanged?.();
      await queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY });
    } catch (caught) {
      setError(caught);
    } finally {
      setConnecting(false);
    }
  }, [api, onChanged, queryClient]);

  return { supported, connecting, error, connectPush, disconnectPush };
}
