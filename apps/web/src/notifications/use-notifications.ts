import {
  DEFAULT_NOTIFICATIONS_LIMIT,
  notificationListSchema,
  unreadCountSchema,
  type NotificationList,
  type UnreadCount,
} from "@gemtrade/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { z } from "zod";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";
import { messageForError } from "../auth/error-messages";
import { useToast } from "../components/Toaster";
import { useRealtime } from "../realtime/RealtimeProvider";
import { NEW_NOTIFICATION_TOAST } from "./notification-text";

const NOTIFICATIONS_QUERY_KEY = ["notifications"] as const;
const UNREAD_COUNT_QUERY_KEY = ["notifications", "unread-count"] as const;
const RECENT_NOTIFICATIONS_QUERY_KEY = ["notifications", "recent"] as const;
const NOTIFICATIONS_FEED_QUERY_KEY = ["notifications", "feed"] as const;

const RECENT_NOTIFICATIONS_LIMIT = 10;

const readAllResponseSchema = z.object({ updated: z.number().int().min(0) });

interface ListNotificationsParams {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

interface NotificationsApi {
  list(params?: ListNotificationsParams): Promise<NotificationList>;
  unreadCount(): Promise<UnreadCount>;
  markRead(id: string): Promise<void>;
  markAllRead(): Promise<{ readonly updated: number }>;
}

function buildListPath(params: ListNotificationsParams = {}): string {
  const query = new URLSearchParams();
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.cursor !== undefined) query.set("cursor", params.cursor);
  const qs = query.toString();
  return qs.length > 0 ? `/notifications?${qs}` : "/notifications";
}

function createNotificationsApi(client: ApiClient): NotificationsApi {
  return {
    list: async (params) => notificationListSchema.parse(await client.send("GET", buildListPath(params))),
    unreadCount: async () => unreadCountSchema.parse(await client.send("GET", "/notifications/unread-count")),
    markRead: async (id) => {
      await client.send("POST", `/notifications/${encodeURIComponent(id)}/read`);
    },
    markAllRead: async () => readAllResponseSchema.parse(await client.send("POST", "/notifications/read-all")),
  };
}

function useNotificationsApi(): NotificationsApi {
  const client = useApi();
  return useMemo(() => createNotificationsApi(client), [client]);
}

export function useUnreadCount(enabled: boolean) {
  const api = useNotificationsApi();
  return useQuery({
    queryKey: UNREAD_COUNT_QUERY_KEY,
    queryFn: () => api.unreadCount(),
    enabled,
    refetchOnWindowFocus: true,
  });
}

export function useRecentNotifications(enabled: boolean) {
  const api = useNotificationsApi();
  return useQuery({
    queryKey: RECENT_NOTIFICATIONS_QUERY_KEY,
    queryFn: () => api.list({ limit: RECENT_NOTIFICATIONS_LIMIT }),
    enabled,
  });
}

export function useNotificationsFeed(enabled: boolean) {
  const api = useNotificationsApi();
  return useInfiniteQuery({
    queryKey: NOTIFICATIONS_FEED_QUERY_KEY,
    queryFn: ({ pageParam }) => api.list({ limit: DEFAULT_NOTIFICATIONS_LIMIT, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
  });
}

export function useMarkNotificationRead() {
  const api = useNotificationsApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (id: string) => api.markRead(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY }),
    onError: (error) => toast(messageForError(error)),
  });
}

export function useMarkAllNotificationsRead() {
  const api = useNotificationsApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: () => api.markAllRead(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY }),
    onError: (error) => toast(messageForError(error)),
  });
}

/** Subscribes to `user:{userId}` notification WS events: refreshes queries and shows a toast. StrictMode-safe. */
export function useNotificationEvents(userId: string | undefined): void {
  const queryClient = useQueryClient();
  const { client } = useRealtime();
  const toast = useToast();

  useEffect(() => {
    if (!client || !userId) return;
    const unsubChannel = client.subscribe([`user:${userId}`]);
    const invalidate = () => {
      void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY });
    };
    const unsubEvent = client.onEvent("notification", () => {
      invalidate();
      toast(NEW_NOTIFICATION_TOAST);
    });
    const unsubReconnect = client.onReconnect(invalidate);
    return () => {
      unsubChannel();
      unsubEvent();
      unsubReconnect();
    };
  }, [client, queryClient, toast, userId]);
}
