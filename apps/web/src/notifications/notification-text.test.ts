import { NOTIFICATION_TYPES, type NotificationType } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { formatNotification, formatUnreadBadge, formatVnDateTime } from "./notification-text";

const COUNT_ZERO = 0;
const COUNT_FIVE = 5;
const COUNT_NINETY_NINE = 99;
const COUNT_ONE_HUNDRED = 100;
const FILLED_QTY = 1000;
const AVG_PRICE = 44500;
const EMAIL_LIMIT = 20;
const SAMPLE_ORDER_ID = "44444444-4444-4444-8444-444444444444";

describe("formatUnreadBadge", () => {
  it("hides badge at zero, shows exact count up to 99, and caps above 99 at 99+", () => {
    expect(formatUnreadBadge(COUNT_ZERO)).toBeNull();
    expect(formatUnreadBadge(COUNT_FIVE)).toBe("5");
    expect(formatUnreadBadge(COUNT_NINETY_NINE)).toBe("99");
    expect(formatUnreadBadge(COUNT_ONE_HUNDRED)).toBe("99+");
  });
});

describe("formatVnDateTime", () => {
  it("formats ISO timestamps in Asia/Ho_Chi_Minh (UTC+7) as dd/MM/yyyy HH:mm", () => {
    expect(formatVnDateTime("2026-05-15T02:30:00.000Z")).toBe("15/05/2026 09:30");
    expect(formatVnDateTime("2026-05-14T17:05:00.000Z")).toBe("15/05/2026 00:05");
  });
});

const SAMPLE_PAYLOADS: Record<NotificationType, Record<string, unknown>> = {
  alert_fired: { symbol: "VNM", condition: "Giá >= 70.000" },
  alert_expired: { symbol: "HPG" },
  alert_disabled: { symbol: "FPT" },
  order_filled: { symbol: "VCB", side: "MUA", filledQty: FILLED_QTY, avgPrice: AVG_PRICE },
  margin_warning: {},
  margin_liquidation: {},
  futures_settled: { symbol: "VN30F2605" },
  email_limit_reached: { limit: EMAIL_LIMIT },
  screen_changed: {
    screenId: "11111111-1111-4111-8111-111111111111",
    screenName: "Cổ phiếu giá trị",
    asOf: "2030-04-02",
    entered: ["FPT", "VNM"],
    exited: ["HPG"],
    enteredCount: 2,
    exitedCount: 1,
  },
  backtest_done: {
    runId: "22222222-2222-4222-8222-222222222222",
    status: "done",
    tradeCount: 12,
  },
  conditional_triggered: { symbol: "FPT", kind: "stop_loss", quantity: 100, triggerPrice: AVG_PRICE, orderType: "MKT" },
  conditional_rejected: { symbol: "FPT", kind: "take_profit", triggerPrice: 50_000, rejectCode: "ORDER_POSITION_INSUFFICIENT" },
  calendar_event: { symbol: "FPT", kind: "ex_date", date: "2030-03-05", title: "FPT giao dịch không hưởng quyền" },
  market_degraded: { market: "us", tradingDate: "2031-03-07", since: "2031-03-07T15:20:00.000Z" },
  blog_moderated: { postSlug: "bai-viet-0a1b2c3d", postTitle: "Bài viết", outcome: "removed", reason: "Spam" },
  blog_comment: { postSlug: "bai-viet-0a1b2c3d", postTitle: "Bài viết" },
  blog_reply: { postSlug: "bai-viet-0a1b2c3d", postTitle: "Bài viết" },
};

describe("formatNotification", () => {
  it("produces non-empty Vietnamese copy and valid href for every NotificationType", () => {
    for (const type of NOTIFICATION_TYPES) {
      const display = formatNotification({ type, payload: SAMPLE_PAYLOADS[type] });
      expect(display.title.length).toBeGreaterThan(0);
      expect(display.body.length).toBeGreaterThan(0);
      expect(display.href.startsWith("/")).toBe(true);
    }
  });

  it("routes alert notifications to /symbol/{symbol} and falls back to /notifications without symbol", () => {
    const fired = formatNotification({
      type: "alert_fired",
      payload: { symbol: "VNM", condition: "Giá >= 70.000" },
    });
    expect(fired.title).toContain("VNM");
    expect(fired.body).toContain("Giá >= 70.000");
    expect(fired.href).toBe("/symbol/VNM");

    expect(formatNotification({ type: "alert_expired", payload: { symbol: "HPG" } }).href).toBe("/symbol/HPG");
    expect(formatNotification({ type: "alert_disabled", payload: { symbol: "FPT" } }).href).toBe("/symbol/FPT");
    expect(formatNotification({ type: "alert_fired", payload: {} }).href).toBe("/notifications");
  });
});

describe("formatNotification community blog types (BR-213)", () => {
  const payload = { postSlug: "bai-viet-0a1b2c3d", postTitle: "Bài viết" };

  it("opens the post for comments, replies and restored posts", () => {
    expect(formatNotification({ type: "blog_comment", payload }).href).toBe("/blog/bai-viet-0a1b2c3d");
    expect(formatNotification({ type: "blog_reply", payload }).href).toBe("/blog/bai-viet-0a1b2c3d");
    expect(formatNotification({ type: "blog_moderated", payload: { ...payload, outcome: "restored" } }).href).toBe("/blog/bai-viet-0a1b2c3d");
  });

  it("opens the writer's own list when the post is no longer public, with the reason", () => {
    const removed = formatNotification({ type: "blog_moderated", payload: { ...payload, outcome: "removed", reason: "Khuyến nghị mua" } });
    expect(removed.href).toBe("/my-posts");
    expect(removed.body).toContain("Khuyến nghị mua");
    expect(formatNotification({ type: "blog_moderated", payload: { ...payload, outcome: "auto_hidden" } }).href).toBe("/my-posts");
  });
});

describe("formatNotification trading and system types", () => {
  it("routes trading and expiry notifications to /trade and system limit to /notifications", () => {
    const filledBuy = formatNotification({
      type: "order_filled",
      payload: {
        orderId: SAMPLE_ORDER_ID,
        symbol: "VCB",
        side: "buy",
        filledQty: FILLED_QTY,
        avgPrice: AVG_PRICE,
        status: "filled",
      },
    });
    expect(filledBuy.title).toContain("VCB");
    expect(filledBuy.body).toContain("Mua");
    expect(filledBuy.body).toContain("1.000");
    expect(filledBuy.body).toContain("44.500");
    expect(filledBuy.href).toBe("/trade");

    const filledSell = formatNotification({
      type: "order_filled",
      payload: { orderId: SAMPLE_ORDER_ID, symbol: "VNM", side: "sell", filledQty: FILLED_QTY, avgPrice: AVG_PRICE },
    });
    expect(filledSell.body).toContain("Bán");

    expect(formatNotification({ type: "margin_warning", payload: {} }).href).toBe("/trade");
    expect(formatNotification({ type: "margin_liquidation", payload: {} }).href).toBe("/trade");
    expect(formatNotification({ type: "futures_settled", payload: { symbol: "VN30F2605" } }).href).toBe("/trade");

    const emailLimit = formatNotification({
      type: "email_limit_reached",
      payload: { limit: EMAIL_LIMIT },
    });
    expect(emailLimit.body).toContain("20");
    expect(emailLimit.href).toBe("/notifications");

    const screenChanged = formatNotification({
      type: "screen_changed",
      payload: {
        screenId: "11111111-1111-4111-8111-111111111111",
        screenName: "Cổ phiếu giá trị",
        asOf: "2030-04-02",
        entered: ["FPT", "VNM"],
        exited: ["HPG"],
        enteredCount: 2,
        exitedCount: 1,
      },
    });
    expect(screenChanged.title).toContain("Cổ phiếu giá trị");
    expect(screenChanged.body).toContain("2");
    expect(screenChanged.body).toContain("1");
    expect(screenChanged.href).toBe("/screener");
  });
});

describe("formatNotification backtest_done", () => {
  it("formats completed and failed backtest_done notifications and routes to /backtest", () => {
    const backtestDone = formatNotification({
      type: "backtest_done",
      payload: {
        runId: "22222222-2222-4222-8222-222222222222",
        status: "done",
        tradeCount: 12,
      },
    });
    expect(backtestDone.title).toContain("Backtest");
    expect(backtestDone.body).toContain("12");
    expect(backtestDone.href).toBe("/backtest");

    const backtestFailed = formatNotification({
      type: "backtest_done",
      payload: {
        runId: "22222222-2222-4222-8222-222222222222",
        status: "failed",
      },
    });
    expect(backtestFailed.title).toContain("thất bại");
    expect(backtestFailed.href).toBe("/backtest");
  });
});

describe("formatNotification conditional and calendar types (F-26, F-27)", () => {
  it("titles a triggered stop-loss with side, quantity and the vi-VN trigger price, linking to /trade", () => {
    const display = formatNotification({
      type: "conditional_triggered",
      payload: { symbol: "FPT", kind: "stop_loss", quantity: 100, triggerPrice: AVG_PRICE, orderType: "MKT" },
    });
    expect(display.title).toBe("Lệnh điều kiện đã kích hoạt: FPT bán 100 @ 44.500");
    expect(display.body).toBe("Lệnh cắt lỗ FPT chạm giá 44.500 và đã đặt lệnh bán 100 cổ phiếu (MKT).");
    expect(display.href).toBe("/trade");
  });

  it("explains a rejected conditional with the Vietnamese reason for its problem code", () => {
    const display = formatNotification({
      type: "conditional_rejected",
      payload: { symbol: "FPT", kind: "take_profit", triggerPrice: 50_000, rejectCode: "ORDER_POSITION_INSUFFICIENT" },
    });
    expect(display.title).toBe("Lệnh điều kiện bị từ chối: FPT");
    expect(display.body).toBe(
      "Lệnh chốt lời FPT chạm giá 50.000 nhưng không đặt được lệnh: Số lượng chứng khoán khả dụng không đủ.",
    );
  });

  it("dates a calendar reminder dd/mm/yyyy and links to /calendar", () => {
    const display = formatNotification({
      type: "calendar_event",
      payload: { symbol: "FPT", kind: "ex_date", date: "2030-03-05", title: "FPT giao dịch không hưởng quyền" },
    });
    expect(display.title).toBe("Lịch sự kiện 05/03/2030: FPT giao dịch không hưởng quyền");
    expect(display.href).toBe("/calendar");
  });
});

describe("formatNotification market_degraded (BR-176)", () => {
  it("explains the US degraded mode and links to /trade (BR-176)", () => {
    const display = formatNotification({
      type: "market_degraded",
      payload: { market: "us", tradingDate: "2031-03-07", since: "2031-03-07T15:20:00.000Z" },
    });
    expect(display.title).toBe("Thị trường Mỹ tạm ngừng nhận lệnh mới");
    expect(display.body).toContain("Lệnh đang chờ của bạn được giữ lại");
    expect(display.href).toBe("/trade");
  });

  it.each([
    { market: "tse", title: "Thị trường Nhật (TSE) tạm ngừng nhận lệnh mới" },
    { market: "xetra", title: "Thị trường Đức (XETRA) tạm ngừng nhận lệnh mới" },
    { market: "lse", title: "Thị trường Anh (LSE) tạm ngừng nhận lệnh mới" },
    { market: "paris", title: "Thị trường Pháp (Euronext Paris) tạm ngừng nhận lệnh mới" },
  ])("names the $market market in the degraded notice (BR-176)", ({ market, title }) => {
    const display = formatNotification({ type: "market_degraded", payload: { market, tradingDate: "2031-03-03", since: null } });
    expect(display.title).toBe(title);
    expect(display.body).toContain("Lệnh đang chờ của bạn được giữ lại");
    expect(display.href).toBe("/trade");
  });

  it("falls back to the US wording for a payload without a known market", () => {
    expect(formatNotification({ type: "market_degraded", payload: { market: "vn" } }).title).toBe("Thị trường Mỹ tạm ngừng nhận lệnh mới");
  });
});

describe("formatNotification futures conditionals", () => {
  it("formats futures buy-side triggered and rejected conditionals with priceScale=1 and hợp đồng", () => {
    const triggered = formatNotification({
      type: "conditional_triggered",
      payload: { symbol: "VN30F1M", side: "buy", kind: "stop_loss", quantity: 2, triggerPrice: 13_200, priceScale: 1, orderType: "MKT" },
    });
    expect(triggered.title).toBe("Lệnh điều kiện đã kích hoạt: VN30F1M mua 2 @ 1.320,0");
    expect(triggered.body).toBe("Lệnh cắt lỗ VN30F1M chạm giá 1.320,0 và đã đặt lệnh mua 2 hợp đồng (MKT).");

    const rejected = formatNotification({
      type: "conditional_rejected",
      payload: { symbol: "VN30F1M", side: "buy", kind: "take_profit", triggerPrice: 12_800, priceScale: 1, rejectCode: "CONDITIONAL_POSITION_CLOSED" },
    });
    expect(rejected.title).toBe("Lệnh điều kiện bị từ chối: VN30F1M");
    expect(rejected.body).toBe(
      "Lệnh chốt lời VN30F1M chạm giá 1.280,0 nhưng không đặt được lệnh: Vị thế đã đóng hoặc đảo chiều; lệnh điều kiện không được gửi.",
    );
  });
});
