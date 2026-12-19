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

  it("names the TSE market in the degraded-mode notice (BR-176)", () => {
    const rendered = renderNotification(notification("market_degraded", { market: "tse", tradingDate: "2031-03-03", since: null }), LINKS);
    expect(rendered.subject).toBe("Thị trường Nhật (TSE) tạm ngừng nhận lệnh mới");
    expect(rendered.text).toContain("Nguồn giá Nhật (TSE) mất kết nối");
  });

  it("has a non-empty template for every notification type", () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(renderNotification(notification(type, {}), LINKS).subject.length).toBeGreaterThan(0);
    }
  });
});

describe("futures conditional notification templates (FR1, FRF2)", () => {
  it("renders a futures buy-side triggered conditional with priceScale=1 and hợp đồng", () => {
    const rendered = renderNotification(
      notification("conditional_triggered", {
        symbol: "VN30F1M",
        side: "buy",
        kind: "stop_loss",
        quantity: 2,
        triggerPrice: 13_200,
        priceScale: 1,
        orderType: "MKT",
        limitPrice: null,
      }),
      LINKS,
    );
    expect(rendered.subject).toBe("Lệnh điều kiện đã kích hoạt: VN30F1M mua 2 @ 1.320,0");
    expect(rendered.text).toContain("Lệnh cắt lỗ VN30F1M chạm giá 1.320,0 và đã đặt lệnh mua 2 hợp đồng (MKT).");
  });

  it("renders CONDITIONAL_POSITION_CLOSED and ORDER_MARGIN_INSUFFICIENT rejection reasons with scaled triggerPrice", () => {
    const closed = renderNotification(
      notification("conditional_rejected", {
        symbol: "VN30F1M",
        side: "buy",
        kind: "stop_loss",
        quantity: 2,
        triggerPrice: 13_200,
        priceScale: 1,
        orderType: "MKT",
        rejectCode: "CONDITIONAL_POSITION_CLOSED",
      }),
      LINKS,
    );
    expect(closed.text).toContain("chạm giá 1.320,0 nhưng không đặt được lệnh: vị thế đã đóng hoặc đảo chiều; lệnh điều kiện không được gửi.");

    const margin = renderNotification(
      notification("conditional_rejected", {
        symbol: "VN30F1M",
        side: "buy",
        kind: "take_profit",
        quantity: 2,
        triggerPrice: 12_800,
        priceScale: 1,
        orderType: "LO",
        rejectCode: "ORDER_MARGIN_INSUFFICIENT",
      }),
      LINKS,
    );
    expect(margin.text).toContain("chạm giá 1.280,0 nhưng không đặt được lệnh: tài sản ký quỹ không đủ cho lệnh mở vị thế này.");
  });
});
