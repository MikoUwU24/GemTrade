import type { Notification } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../api/context";
import { createFakeClient, problem, route, SAMPLE_ME, type FakeRoute } from "../auth/test-utils";
import { createMarketStore } from "../realtime/market-store";
import { RealtimeProvider } from "../realtime/RealtimeProvider";
import type { WsClient } from "../realtime/ws-client";
import { createAppRouter } from "../router";

const ME_PATH = "/auth/me";
const UNREAD_COUNT_PATH = "/notifications/unread-count";
const RECENT_PATH = "/notifications?limit=10";
const READ_ALL_PATH = "/notifications/read-all";
const BELL_LABEL = "Thông báo";
const MARK_ALL_READ_LABEL = "Đánh dấu đã đọc tất cả";
const VIEW_ALL_LABEL = "Xem tất cả";

const COUNT_ZERO = 0;
const COUNT_FIVE = 5;
const COUNT_ONE_HUNDRED = 100;

const ALERT_NOTIF_ID = "22222222-2222-4222-8222-222222222221";
const ORDER_NOTIF_ID = "22222222-2222-4222-8222-222222222222";
const READ_NOTIF_ID = "22222222-2222-4222-8222-222222222223";

function makeNotification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: ALERT_NOTIF_ID,
    type: "alert_fired",
    payload: { symbol: "VNM", condition: "Giá >= 70.000" },
    createdAt: "2026-05-15T02:30:00.000Z",
    readAt: null,
    ...overrides,
  };
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function createFakeWsClient() {
  const eventListeners = new Map<string, Set<(id: string) => void>>();
  const reconnectListeners = new Set<() => void>();
  const subscribedChannels: string[] = [];

  const wsClient: WsClient = {
    status: "open",
    subscribe: (channels) => {
      subscribedChannels.push(...channels);
      return () => {};
    },
    onEvent: (kind, callback) => {
      let set = eventListeners.get(kind);
      if (!set) {
        set = new Set();
        eventListeners.set(kind, set);
      }
      set.add(callback);
      return () => {
        set.delete(callback);
      };
    },
    onReconnect: (callback) => {
      reconnectListeners.add(callback);
      return () => {
        reconnectListeners.delete(callback);
      };
    },
    onStatusChange: () => () => {},
    reconnect: () => {},
    close: () => {},
  };

  const emitEvent = (kind: string, id: string) => {
    for (const listener of eventListeners.get(kind) ?? []) listener(id);
  };

  return { wsClient, emitEvent, subscribedChannels };
}

function renderWithBell(routes: readonly FakeRoute[]) {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  const fake = createFakeClient(routes);
  const ws = createFakeWsClient();
  const store = createMarketStore();
  const router = createAppRouter({ history: createMemoryHistory({ initialEntries: ["/market"] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider client={ws.wsClient} store={store}>
          <RouterProvider router={router} />
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );

  return { ...fake, ...ws, router, queryClient };
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("NotificationBell badge and live updates", () => {
  it("does not render when user is signed out or email is unverified", async () => {
    renderWithBell([route("GET", ME_PATH, () => problem("UNAUTHENTICATED"))]);
    await waitFor(() => expect(screen.getByText("Đăng nhập")).toBeTruthy());
    expect(screen.queryByRole("button", { name: BELL_LABEL })).toBeNull();

    cleanup();

    renderWithBell([route("GET", ME_PATH, () => ({ ...SAMPLE_ME, emailVerified: false }))]);
    await waitFor(() => expect(screen.getByText(SAMPLE_ME.nickname)).toBeTruthy());
    expect(screen.queryByRole("button", { name: BELL_LABEL })).toBeNull();
  });

  it("hides badge at 0, shows exact count at 5, and shows 99+ above 99", async () => {
    renderWithBell([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: COUNT_ZERO })),
    ]);
    const bellZero = await screen.findByRole("button", { name: BELL_LABEL });
    expect(bellZero.textContent?.trim()).toBe("");

    cleanup();

    renderWithBell([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: COUNT_FIVE })),
    ]);
    expect(await screen.findByText("5")).toBeTruthy();

    cleanup();

    renderWithBell([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: COUNT_ONE_HUNDRED })),
    ]);
    expect(await screen.findByText("99+")).toBeTruthy();
  });
});

describe("NotificationBell live WS updates", () => {
  it("refreshes unread count, recent list, and shows a Vietnamese toast on WS notification event", async () => {
    let unread = COUNT_ZERO;
    let items: Notification[] = [];
    const { emitEvent, subscribedChannels } = renderWithBell([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: unread })),
      route("GET", RECENT_PATH, () => ({ items, nextCursor: null })),
    ]);

    const bell = await screen.findByRole("button", { name: BELL_LABEL });
    await waitFor(() => expect(subscribedChannels).toContain(`user:${SAMPLE_ME.id}`));
    fireEvent.click(bell);
    expect(await screen.findByText("Chưa có thông báo nào.")).toBeTruthy();

    unread = COUNT_FIVE;
    items = [makeNotification({ id: ALERT_NOTIF_ID, type: "alert_fired", payload: { symbol: "VNM" } })];
    act(() => {
      emitEvent("notification", ALERT_NOTIF_ID);
    });

    expect(await screen.findByText("5")).toBeTruthy();
    expect(await screen.findByText("Cảnh báo VNM")).toBeTruthy();
    const toast = await screen.findByText("Bạn có thông báo mới.");
    expect(toast.closest('[role="status"]')).not.toBeNull();
  });
});

describe("NotificationBell popover interactions", () => {
  it("marks unread alert_fired item read and navigates to /symbol/{symbol} on click", async () => {
    const alertItem = makeNotification({ id: ALERT_NOTIF_ID, type: "alert_fired", payload: { symbol: "VNM" } });
    const { send, router } = renderWithBell([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: 1 })),
      route("GET", RECENT_PATH, () => ({ items: [alertItem], nextCursor: null })),
      route("POST", `/notifications/${ALERT_NOTIF_ID}/read`, () => undefined),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: BELL_LABEL }));
    const itemButton = await screen.findByRole("button", { name: /VNM/ });
    fireEvent.click(itemButton);

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("POST", `/notifications/${ALERT_NOTIF_ID}/read`);
      expect(router.state.location.pathname).toBe("/symbol/VNM");
    });
  });

  it("marks unread order_filled item read and skips read call for already-read item", async () => {
    const orderItem = makeNotification({ id: ORDER_NOTIF_ID, type: "order_filled", payload: { symbol: "VCB" } });
    const readItem = makeNotification({
      id: READ_NOTIF_ID,
      type: "alert_expired",
      payload: { symbol: "HPG" },
      readAt: "2026-05-15T03:00:00.000Z",
    });
    const { send, router } = renderWithBell([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: 1 })),
      route("GET", RECENT_PATH, () => ({ items: [orderItem, readItem], nextCursor: null })),
      route("POST", `/notifications/${ORDER_NOTIF_ID}/read`, () => undefined),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: BELL_LABEL }));
    fireEvent.click(await screen.findByRole("button", { name: /Khớp lệnh VCB/ }));

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("POST", `/notifications/${ORDER_NOTIF_ID}/read`);
      expect(router.state.location.pathname).toBe("/trade");
    });

    fireEvent.click(screen.getByRole("button", { name: BELL_LABEL }));
    fireEvent.click(await screen.findByRole("button", { name: /HPG/ }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/symbol/HPG");
    });
    expect(send).not.toHaveBeenCalledWith("POST", `/notifications/${READ_NOTIF_ID}/read`);
  });
});

describe("NotificationBell header and footer actions", () => {
  it("supports mark all read and Xem tất cả link to /notifications", async () => {
    const item = makeNotification();
    const { send, router } = renderWithBell([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_COUNT_PATH, () => ({ count: 1 })),
      route("GET", RECENT_PATH, () => ({ items: [item], nextCursor: null })),
      route("GET", "/notifications?limit=20", () => ({ items: [item], nextCursor: null })),
      route("POST", READ_ALL_PATH, () => ({ updated: 1 })),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: BELL_LABEL }));
    fireEvent.click(await screen.findByRole("button", { name: MARK_ALL_READ_LABEL }));

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("POST", READ_ALL_PATH);
    });

    fireEvent.click(screen.getByRole("link", { name: VIEW_ALL_LABEL }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/notifications");
    });
  });
});
