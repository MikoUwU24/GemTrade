import { NOTIFICATION_TYPES, type Notification, type NotificationType } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { renderNotification } from "./email-templates.js";

const LINKS = { appOrigin: "https://app.test", unsubscribeUrl: "https://app.test/u/x" } as const;

function notification(type: NotificationType, payload: Record<string, unknown>): Notification {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    type,
    payload,
    createdAt: "2030-03-04T03:16:00.000Z",
    readAt: null,
  } as Notification;
}

describe("notification templates (F-26, F-27)", () => {
  it("renders a triggered stop-loss in Vietnamese with vi-VN prices", () => {
    const rendered = renderNotification(
      notification("conditional_triggered", { symbol: "FPT", kind: "stop_loss", quantity: 100, triggerPrice: 44_500, orderType: "MKT", limitPrice: null }),
      LINKS,
    );
    expect(rendered.subject).toBe("Lệnh điều kiện đã kích hoạt: FPT bán 100 @ 44.500");
    expect(rendered.text).toContain("Lệnh cắt lỗ FPT chạm giá 44.500 và đã đặt lệnh bán 100 cổ phiếu (MKT).");
  });

  it("renders a rejected take-profit with the Vietnamese reason", () => {
    const rendered = renderNotification(
      notification("conditional_rejected", {
        symbol: "FPT",
        kind: "take_profit",
        quantity: 100,
        triggerPrice: 50_000,
        orderType: "LO",
        limitPrice: 50_000,
        rejectCode: "ORDER_POSITION_INSUFFICIENT",
        rejectDetail: "not enough shares",
      }),
      LINKS,
    );
    expect(rendered.subject).toBe("Lệnh điều kiện bị từ chối: FPT");
    expect(rendered.text).toContain("Lệnh chốt lời FPT chạm giá 50.000 nhưng không đặt được lệnh: không đủ cổ phiếu khả dụng để bán.");
  });

  it("renders a calendar reminder with a dd/mm/yyyy date", () => {
    const rendered = renderNotification(
      notification("calendar_event", { symbol: "FPT", kind: "ex_date", date: "2030-03-05", title: "FPT giao dịch không hưởng quyền" }),
      LINKS,
    );
    expect(rendered.subject).toBe("Lịch sự kiện 05/03/2030: FPT giao dịch không hưởng quyền");
  });

  it("renders the US degraded-mode notice (BR-176)", () => {
    const rendered = renderNotification(notification("market_degraded", { market: "us", tradingDate: "2031-03-07", since: null }), LINKS);
    expect(rendered.subject).toBe("Thị trường Mỹ tạm ngừng nhận lệnh mới");
    expect(rendered.text).toContain("Lệnh đang chờ của bạn được giữ lại");
  });

  it("has a non-empty template for every notification type", () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(renderNotification(notification(type, {}), LINKS).subject.length).toBeGreaterThan(0);
    }
  });
});
