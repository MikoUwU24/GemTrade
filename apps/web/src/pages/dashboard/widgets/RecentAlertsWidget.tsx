import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { formatNotification, formatVnDateTime } from "../../../notifications/notification-text";
import { useRecentNotifications } from "../../../notifications/use-notifications";

const MAX_ITEMS = 6;

export function RecentAlertsWidget() {
  const notificationsQuery = useRecentNotifications(true);
  const alertItems = useMemo(
    () =>
      (notificationsQuery.data?.items ?? [])
        .filter((item) => item.type === "alert_fired")
        .slice(0, MAX_ITEMS),
    [notificationsQuery.data],
  );

  if (notificationsQuery.isLoading) {
    return <p className="text-xs text-muted-foreground">Đang tải cảnh báo…</p>;
  }
  if (notificationsQuery.isError) {
    return <p role="alert" className="text-xs text-destructive">Không tải được thông báo cảnh báo.</p>;
  }

  return (
    <div className="flex h-full flex-col gap-2 text-xs">
      {alertItems.length === 0 ? (
        <p className="text-muted-foreground">Chưa có cảnh báo nào được kích hoạt gần đây.</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {alertItems.map((item) => {
            const display = formatNotification(item);
            return (
              <li key={item.id} className="py-1.5 first:pt-0 last:pb-0">
                <Link to={display.href} className="block hover:text-primary">
                  <p className="font-medium">{display.title}</p>
                  <p className="text-[11px] text-muted-foreground">{formatVnDateTime(item.createdAt)}</p>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-auto border-t pt-2 text-right">
        <Link to="/alerts" className="text-primary hover:underline">
          Quản lý cảnh báo →
        </Link>
      </div>
    </div>
  );
}
