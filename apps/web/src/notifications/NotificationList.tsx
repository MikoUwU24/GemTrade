import type { Notification } from "@gemtrade/contracts";
import { useCallback } from "react";
import { cn } from "@/lib/utils";
import { formatNotification, formatVnDateTime } from "./notification-text";

export interface NotificationListProperties {
  readonly items: readonly Notification[];
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
  readonly onSelectItem: (notification: Notification) => void;
  readonly emptyMessage?: string;
}

const DEFAULT_EMPTY_MESSAGE = "Chưa có thông báo nào.";

interface NotificationRowProperties {
  readonly notification: Notification;
  readonly onSelect: (notification: Notification) => void;
}

function NotificationRow({ notification, onSelect }: NotificationRowProperties) {
  const display = formatNotification(notification);
  const isUnread = notification.readAt === null;
  const handleClick = useCallback(() => onSelect(notification), [notification, onSelect]);

  return (
    <li>
      <button
        type="button"
        onClick={handleClick}
        className={cn(
          "flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-accent/60",
          isUnread && "bg-primary/5",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "mt-1.5 size-2 shrink-0 rounded-full",
            isUnread ? "bg-primary" : "bg-transparent",
          )}
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className={cn("block text-sm leading-snug", isUnread ? "font-semibold" : "font-normal")}>
            {display.title}
          </span>
          <span className="block text-xs text-muted-foreground">{display.body}</span>
          <span className="block text-[11px] text-muted-foreground tabular-nums">
            {formatVnDateTime(notification.createdAt)}
          </span>
        </span>
      </button>
    </li>
  );
}

export function NotificationList({
  items,
  isLoading,
  errorMessage,
  onSelectItem,
  emptyMessage = DEFAULT_EMPTY_MESSAGE,
}: NotificationListProperties) {
  if (errorMessage !== null) {
    return (
      <p role="alert" className="p-3 text-sm text-destructive">
        {errorMessage}
      </p>
    );
  }
  if (isLoading) {
    return <p className="p-3 text-sm text-muted-foreground">Đang tải thông báo...</p>;
  }
  if (items.length === 0) {
    return <p className="p-3 text-sm text-muted-foreground">{emptyMessage}</p>;
  }
  return (
    <ul className="divide-y divide-border">
      {items.map((item) => (
        <NotificationRow key={item.id} notification={item} onSelect={onSelectItem} />
      ))}
    </ul>
  );
}
