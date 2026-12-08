import type { Notification } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { formatNotification, formatVnDateTime } from "../../../notifications/notification-text";
import { useRecentNotifications } from "../../../notifications/use-notifications";
import { useSavedScreens } from "../../screener/use-screener";

const MAX_NOTIFICATIONS = 4;

function ScreenNotificationsSection({ items }: { readonly items: readonly Notification[] }) {
  if (items.length === 0) return null;
  return (
    <div className="border-t pt-2">
      <h3 className="mb-1 text-[11px] font-semibold uppercase text-muted-foreground">Thay đổi gần nhất</h3>
      <ul className="flex flex-col divide-y">
        {items.map((item) => {
          const display = formatNotification(item);
          return (
            <li key={item.id} className="py-1.5 first:pt-0 last:pb-0">
              <p className="font-medium">{display.title}</p>
              <p className="text-[11px] text-muted-foreground">{display.body}</p>
              <p className="text-[11px] text-muted-foreground">{formatVnDateTime(item.createdAt)}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ScreenWatchWidget() {
  const savedQuery = useSavedScreens(true);
  const notificationsQuery = useRecentNotifications(true);

  const watchedScreens = useMemo(
    () => (savedQuery.data ?? []).filter((screen) => screen.notifyOnChange && screen.query !== null && screen.invalidReason === null),
    [savedQuery.data],
  );
  const screenNotifications = useMemo(
    () =>
      (notificationsQuery.data?.items ?? [])
        .filter((item) => item.type === "screen_changed")
        .slice(0, MAX_NOTIFICATIONS),
    [notificationsQuery.data],
  );

  if (savedQuery.isLoading) {
    return <p className="text-xs text-muted-foreground">Đang tải bộ lọc theo dõi…</p>;
  }
  if (savedQuery.isError) {
    return <p role="alert" className="text-xs text-destructive">Không tải được bộ lọc theo dõi.</p>;
  }

  return (
    <div className="flex h-full flex-col gap-3 text-xs">
      <div>
        <h3 className="mb-1 text-[11px] font-semibold uppercase text-muted-foreground">
          Đang bật thông báo ({watchedScreens.length})
        </h3>
        {watchedScreens.length === 0 ? (
          <p className="text-muted-foreground">Chưa có bộ lọc nào bật thông báo thay đổi.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {watchedScreens.map((screen) => (
              <li key={screen.id} className="truncate font-medium">
                {screen.name}
              </li>
            ))}
          </ul>
        )}
      </div>

      <ScreenNotificationsSection items={screenNotifications} />

      <div className="mt-auto border-t pt-2 text-right">
        <Link to="/screener" className="text-primary hover:underline">
          Mở bộ lọc →
        </Link>
      </div>
    </div>
  );
}
