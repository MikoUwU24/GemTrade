import type { Notification } from "@gemtrade/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { messageForError } from "../auth/error-messages";
import { useMe } from "../auth/use-me";
import { NotificationList } from "./NotificationList";
import { formatNotification, formatUnreadBadge } from "./notification-text";
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotificationEvents,
  useRecentNotifications,
  useUnreadCount,
} from "./use-notifications";

interface BellPopoverBodyProperties {
  readonly items: readonly Notification[];
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
  readonly canMarkAllRead: boolean;
  readonly onMarkAllRead: () => void;
  readonly onSelectItem: (notification: Notification) => void;
  readonly onClose: () => void;
}

function BellPopoverBody({
  items,
  isLoading,
  errorMessage,
  canMarkAllRead,
  onMarkAllRead,
  onSelectItem,
  onClose,
}: BellPopoverBodyProperties) {
  return (
    <PopoverContent align="end" className="w-80 p-0 sm:w-96">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <span className="text-sm font-semibold">Thông báo</span>
        <Button
          variant="ghost"
          size="sm"
          className="h-auto px-2 py-1 text-xs"
          disabled={!canMarkAllRead}
          onClick={onMarkAllRead}
        >
          Đánh dấu đã đọc tất cả
        </Button>
      </div>
      <div className="max-h-96 overflow-y-auto">
        <NotificationList
          items={items}
          isLoading={isLoading}
          errorMessage={errorMessage}
          onSelectItem={onSelectItem}
        />
      </div>
      <div className="border-t px-3 py-2 text-center">
        <Link
          to="/notifications"
          onClick={onClose}
          className="text-xs font-medium text-primary hover:underline"
        >
          Xem tất cả
        </Link>
      </div>
    </PopoverContent>
  );
}

export function NotificationBell() {
  const { me } = useMe();
  const isVerified = me !== null && me.emailVerified;
  const [isOpen, setIsOpen] = useState(false);
  const router = useRouter();

  useNotificationEvents(isVerified ? me.id : undefined);
  const unread = useUnreadCount(isVerified);
  const recent = useRecentNotifications(isVerified && isOpen);
  const { mutate: markOneRead } = useMarkNotificationRead();
  const { mutate: markEveryRead, isPending: isMarkingAll } = useMarkAllNotificationsRead();

  const handleSelectItem = useCallback(
    (notification: Notification) => {
      setIsOpen(false);
      if (notification.readAt === null) markOneRead(notification.id);
      router.history.push(formatNotification(notification).href);
    },
    [markOneRead, router],
  );
  const handleMarkAllRead = useCallback(() => markEveryRead(), [markEveryRead]);
  const handleClose = useCallback(() => setIsOpen(false), []);

  if (!isVerified) return null;

  const unreadCount = unread.data?.count ?? 0;
  const badge = formatUnreadBadge(unreadCount);

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Thông báo" className="relative">
          <Bell className="size-4" />
          {badge !== null && (
            <span className="absolute -top-1 -right-1 inline-flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-4 text-destructive-foreground tabular-nums">
              {badge}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <BellPopoverBody
        items={recent.data?.items ?? []}
        isLoading={recent.isLoading}
        errorMessage={recent.isError ? messageForError(recent.error) : null}
        canMarkAllRead={unreadCount > 0 && !isMarkingAll}
        onMarkAllRead={handleMarkAllRead}
        onSelectItem={handleSelectItem}
        onClose={handleClose}
      />
    </Popover>
  );
}
