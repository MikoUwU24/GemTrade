import type { Notification } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

const ME_PATH = "/auth/me";
const UNREAD_COUNT_PATH = "/notifications/unread-count";
const FIRST_PAGE_PATH = "/notifications?limit=20";
const NEXT_CURSOR = "2026-05-15T02:30:00.000Z|33333333-3333-4333-8333-333333333331";
const SECOND_PAGE_PATH = `/notifications?limit=20&cursor=${encodeURIComponent(NEXT_CURSOR)}`;
const READ_ALL_PATH = "/notifications/read-all";
const HTTP_SERVER_ERROR = 500;

const FIRST_ID = "33333333-3333-4333-8333-333333333331";
const SECOND_ID = "33333333-3333-4333-8333-333333333332";

const FIRST_ITEM: Notification = {
  id: FIRST_ID,
  type: "alert_fired",
  payload: { symbol: "VNM", condition: "Giá >= 70.000" },
  createdAt: "2026-05-15T02:30:00.000Z",
  readAt: null,
};

const SECOND_ITEM: Notification = {
  id: SECOND_ID,
  type: "margin_warning",
  payload: {},
  createdAt: "2026-05-14T17:05:00.000Z",
  readAt: "2026-05-14T18:00:00.000Z",
};

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("NotificationsPage", () => {
  it("loads notifications with VN timestamps and paginates with cursor via Tải thêm", async () => {
    renderApp("/notifications", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: 1 })),
      route("GET", FIRST_PAGE_PATH, () => ({ items: [FIRST_ITEM], nextCursor: NEXT_CURSOR })),
      route("GET", SECOND_PAGE_PATH, () => ({ items: [SECOND_ITEM], nextCursor: null })),
    ]);

    expect(await screen.findByText("Cảnh báo VNM: Giá >= 70.000")).toBeTruthy();
    expect(screen.getByText("15/05/2026 09:30")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Tải thêm" }));

    expect(await screen.findByText("Cảnh báo ký quỹ")).toBeTruthy();
    expect(screen.getByText("15/05/2026 00:05")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tải thêm" })).toBeNull();
  });

  it("marks all notifications read and navigates when clicking an unread item", async () => {
    const { send, router } = renderApp("/notifications", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: 1 })),
      route("GET", FIRST_PAGE_PATH, () => ({ items: [FIRST_ITEM], nextCursor: null })),
      route("POST", READ_ALL_PATH, () => ({ updated: 1 })),
      route("POST", `/notifications/${FIRST_ID}/read`, () => undefined),
    ]);

    const markAllButton = await screen.findByRole("button", { name: "Đánh dấu đã đọc tất cả" });
    await waitFor(() => expect(markAllButton.hasAttribute("disabled")).toBe(false));
    fireEvent.click(markAllButton);
    await waitFor(() => expect(send).toHaveBeenCalledWith("POST", READ_ALL_PATH));

    fireEvent.click(screen.getByRole("button", { name: /Cảnh báo VNM/ }));
    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("POST", `/notifications/${FIRST_ID}/read`);
      expect(router.state.location.pathname).toBe("/symbol/VNM");
    });
  });

  it("displays an error in role=alert when loading notifications fails", async () => {
    renderApp("/notifications", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: 0 })),
      route("GET", FIRST_PAGE_PATH, () => new ApiError({ status: HTTP_SERVER_ERROR, code: "INTERNAL" })),
    ]);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Đã có lỗi xảy ra");
    });
  });
});
