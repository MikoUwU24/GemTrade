import type { Notification } from "@gemtrade/contracts";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { messageForError } from "../../auth/error-messages";
import { useMe } from "../../auth/use-me";
import { NotificationList } from "../../notifications/NotificationList";
import { formatNotification } from "../../notifications/notification-text";
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotificationsFeed,
  useUnreadCount,
} from "../../notifications/use-notifications";

interface NotificationsHeaderProperties {
  readonly canMarkAllRead: boolean;
  readonly onMarkAllRead: () => void;
}

function NotificationsHeader({ canMarkAllRead, onMarkAllRead }: NotificationsHeaderProperties) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-lg font-semibold">Thông báo</h1>
      <Button variant="outline" size="sm" disabled={!canMarkAllRead} onClick={onMarkAllRead}>
        Đánh dấu đã đọc tất cả
      </Button>
    </div>
  );
}

export function NotificationsPage() {
  const { me } = useMe();
  const isVerified = me !== null && me.emailVerified;
  const router = useRouter();

  const feed = useNotificationsFeed(isVerified);
  const unread = useUnreadCount(isVerified);
  const { mutate: markOneRead } = useMarkNotificationRead();
  const { mutate: markEveryRead, isPending: isMarkingAll } = useMarkAllNotificationsRead();

  const items = useMemo(() => feed.data?.pages.flatMap((page) => page.items) ?? [], [feed.data]);
  const { fetchNextPage } = feed;

  const handleSelectItem = useCallback(
    (notification: Notification) => {
      if (notification.readAt === null) markOneRead(notification.id);
      router.history.push(formatNotification(notification).href);
    },
    [markOneRead, router],
  );
  const handleMarkAllRead = useCallback(() => markEveryRead(), [markEveryRead]);
  const handleLoadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  if (me !== null && !me.emailVerified) {
    return (
      <main className="mx-auto max-w-2xl p-4">
        <p role="status" className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">
          Hãy xác thực email trước khi xem thông báo.
        </p>
      </main>
    );
  }

  const unreadCount = unread.data?.count ?? 0;

  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4">
      <NotificationsHeader canMarkAllRead={unreadCount > 0 && !isMarkingAll} onMarkAllRead={handleMarkAllRead} />
      <section className="overflow-hidden rounded-md border bg-panel">
        <NotificationList
          items={items}
          isLoading={feed.isLoading}
          errorMessage={feed.isError ? messageForError(feed.error) : null}
          onSelectItem={handleSelectItem}
        />
      </section>
      {feed.hasNextPage && (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" disabled={feed.isFetchingNextPage} onClick={handleLoadMore}>
            {feed.isFetchingNextPage ? "Đang tải..." : "Tải thêm"}
          </Button>
        </div>
      )}
    </main>
  );
}
