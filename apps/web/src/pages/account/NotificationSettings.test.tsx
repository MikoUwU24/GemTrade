import type { NotificationSettings as NotificationSettingsDto } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../../api/context";
import { createFakeClient, problem, route, type FakeRoute } from "../../auth/test-utils";
import { NotificationSettings } from "./NotificationSettings";

const SETTINGS_PATH = "/notification-settings";
const TELEGRAM_LINK_PATH = "/notification-channels/telegram/link";
const TELEGRAM_CHANNEL_PATH = "/notification-channels/telegram";
const PUSH_KEY_PATH = "/notification-channels/push/key";
const PUSH_CHANNEL_PATH = "/notification-channels/push";
const SAVE_BUTTON = "Lưu cài đặt thông báo";
const TELEGRAM_BOT_LINK_URL = "https://t.me/GemTradeBot?start=one-time-code-123";
const TELEGRAM_LINK_EXPIRES_AT = "2030-01-09T03:10:00.000Z";

function makeSettings(
  overrides: Partial<NotificationSettingsDto> = {},
): NotificationSettingsDto {
  return {
    quiet: { enabled: false, start: "22:00", end: "07:00" },
    channels: {
      email: { connected: true, verified: true },
      telegram: { connected: false },
      push: { connected: false },
    },
    preferences: {
      alerts: { email: true, telegram: false, push: false },
      orders: { email: true, telegram: false, push: false },
      margin: { email: true, telegram: false, push: false },
      expiry: { email: true, telegram: false, push: false },
      system: { email: true, telegram: false, push: false },
      calendar: { email: false, telegram: false, push: false },
    },
    ...overrides,
  };
}

function renderSettings(routes: readonly FakeRoute[]) {
  const fake = createFakeClient(routes);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <NotificationSettings />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return fake;
}

afterEach(() => {
  cleanup();
});

describe("NotificationSettings — channel availability", () => {
  it("disables Telegram and Push switches when unconnected and shows Connect buttons", async () => {
    renderSettings([route("GET", SETTINGS_PATH, () => makeSettings())]);

    const telegramAlertsSwitch = await screen.findByRole("switch", { name: "Cảnh báo - Telegram" });
    const pushAlertsSwitch = screen.getByRole("switch", { name: "Cảnh báo - Web Push" });
    const emailAlertsSwitch = screen.getByRole("switch", { name: "Cảnh báo - Email" });

    expect((telegramAlertsSwitch as HTMLInputElement).disabled).toBe(true);
    expect((pushAlertsSwitch as HTMLInputElement).disabled).toBe(true);
    expect((emailAlertsSwitch as HTMLInputElement).disabled).toBe(false);
    expect(screen.getAllByRole("button", { name: "Kết nối" }).length).toBeGreaterThanOrEqual(1);
  });

  it("lists Lịch sự kiện with its channel switches off by default (BR-129)", async () => {
    renderSettings([route("GET", SETTINGS_PATH, () => makeSettings())]);

    const calendarEmail = await screen.findByRole("switch", { name: "Lịch sự kiện - Email" });
    expect((calendarEmail as HTMLInputElement).checked).toBe(false);
    expect((calendarEmail as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByRole("switch", { name: "Lịch sự kiện - Telegram" }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("switch", { name: "Lịch sự kiện - Web Push" }) as HTMLInputElement).checked).toBe(false);
  });

  it("disables Email switches and shows verification hint when email is unverified", async () => {
    const unverified = makeSettings({
      channels: {
        email: { connected: true, verified: false },
        telegram: { connected: true },
        push: { connected: false },
      },
    });
    renderSettings([route("GET", SETTINGS_PATH, () => unverified)]);

    const emailAlertsSwitch = await screen.findByRole("switch", { name: "Cảnh báo - Email" });
    expect((emailAlertsSwitch as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Xác thực email để nhận")).toBeTruthy();
  });
});

describe("NotificationSettings — saving", () => {
  it("saves updated channel preferences and quiet hours via PUT /notification-settings", async () => {
    const initial = makeSettings();
    let savedBody: unknown;
    const { send } = renderSettings([
      route("GET", SETTINGS_PATH, () => initial),
      route("PUT", SETTINGS_PATH, (options) => {
        savedBody = options?.body;
        const body = options?.body as Pick<NotificationSettingsDto, "quiet" | "preferences">;
        return { ...initial, ...body };
      }),
    ]);

    const emailOrdersSwitch = await screen.findByRole("switch", { name: "Khớp lệnh - Email" });
    fireEvent.click(emailOrdersSwitch);

    const quietSwitch = screen.getByRole("switch", { name: "Bật giờ yên lặng" });
    fireEvent.click(quietSwitch);
    fireEvent.change(screen.getByLabelText("Giờ bắt đầu"), { target: { value: "23:00" } });
    fireEvent.change(screen.getByLabelText("Giờ kết thúc"), { target: { value: "06:30" } });

    fireEvent.click(screen.getByRole("button", { name: SAVE_BUTTON }));

    await waitFor(() => expect(send).toHaveBeenCalledWith("PUT", SETTINGS_PATH, expect.anything()));
    expect(savedBody).toEqual({
      quiet: { enabled: true, start: "23:00", end: "06:30" },
      preferences: {
        ...initial.preferences,
        orders: { email: false, telegram: false, push: false },
      },
    });
    expect(await screen.findByText("Đã lưu cài đặt thông báo.")).toBeTruthy();
  });

  it("renders save errors inside role=alert", async () => {
    renderSettings([
      route("GET", SETTINGS_PATH, () => makeSettings()),
      route("PUT", SETTINGS_PATH, () => problem("VALIDATION_FAILED")),
    ]);

    await screen.findByRole("switch", { name: "Cảnh báo - Email" });
    fireEvent.click(screen.getByRole("button", { name: SAVE_BUTTON }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Thông tin không hợp lệ");
  });
});

describe("NotificationSettings — Telegram connect (F-13)", () => {
  it("hides the Telegram connect button when channels.telegram.available is false", async () => {
    const disabled = makeSettings({
      channels: {
        email: { connected: true, verified: true },
        telegram: { connected: false, available: false },
        push: { connected: false, available: false },
      },
    });
    renderSettings([route("GET", SETTINGS_PATH, () => disabled)]);

    await screen.findByRole("switch", { name: "Cảnh báo - Telegram" });
    expect(screen.queryByRole("button", { name: "Kết nối" })).toBeNull();
  });

  it("creates and displays a Telegram deep link when clicking Kết nối", async () => {
    const enabled = makeSettings({
      channels: {
        email: { connected: true, verified: true },
        telegram: { connected: false, available: true },
        push: { connected: false, available: false },
      },
    });
    const { send } = renderSettings([
      route("GET", SETTINGS_PATH, () => enabled),
      route("POST", TELEGRAM_LINK_PATH, () => ({
        url: TELEGRAM_BOT_LINK_URL,
        expiresAt: TELEGRAM_LINK_EXPIRES_AT,
      })),
    ]);

    const connectButton = await screen.findByRole("button", { name: "Kết nối" });
    fireEvent.click(connectButton);

    await waitFor(() => expect(send).toHaveBeenCalledWith("POST", TELEGRAM_LINK_PATH));
    const link = await screen.findByRole("link", { name: TELEGRAM_BOT_LINK_URL });
    expect(link.getAttribute("href")).toBe(TELEGRAM_BOT_LINK_URL);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });
});

describe("NotificationSettings — Telegram disconnect (F-13)", () => {
  it("shows Ngắt kết nối when Telegram is connected and calls DELETE on click", async () => {
    let connected = true;
    const { send } = renderSettings([
      route("GET", SETTINGS_PATH, () =>
        makeSettings({
          channels: {
            email: { connected: true, verified: true },
            telegram: { connected, available: true },
            push: { connected: false, available: false },
          },
        }),
      ),
      route("DELETE", TELEGRAM_CHANNEL_PATH, () => {
        connected = false;
        return undefined;
      }),
    ]);

    const disconnectButton = await screen.findByRole("button", { name: "Ngắt kết nối" });
    fireEvent.click(disconnectButton);

    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", TELEGRAM_CHANNEL_PATH));
    await screen.findByRole("button", { name: "Kết nối" });
  });
});

describe("NotificationSettings — Web Push (F-13)", () => {
  it("hides Web Push connect button when push is unavailable or browser lacks PushManager", async () => {
    const pushUnavailable = makeSettings({
      channels: {
        email: { connected: true, verified: true },
        telegram: { connected: false, available: false },
        push: { connected: false, available: false },
      },
    });
    renderSettings([route("GET", SETTINGS_PATH, () => pushUnavailable)]);

    await screen.findByRole("switch", { name: "Cảnh báo - Web Push" });
    expect(screen.queryByRole("button", { name: "Kết nối" })).toBeNull();
  });

  it("shows Ngắt kết nối when Web Push is connected and calls DELETE /notification-channels/push", async () => {
    let connected = true;
    const { send } = renderSettings([
      route("GET", SETTINGS_PATH, () =>
        makeSettings({
          channels: {
            email: { connected: true, verified: true },
            telegram: { connected: false, available: false },
            push: { connected, available: true },
          },
          preferences: {
            alerts: { email: true, telegram: false, push: connected },
            orders: { email: true, telegram: false, push: connected },
            margin: { email: true, telegram: false, push: connected },
            expiry: { email: true, telegram: false, push: connected },
            system: { email: true, telegram: false, push: connected },
            calendar: { email: false, telegram: false, push: false },
          },
        }),
      ),
      route("DELETE", PUSH_CHANNEL_PATH, () => {
        connected = false;
        return undefined;
      }),
    ]);

    const pushSwitch = await screen.findByRole("switch", { name: "Cảnh báo - Web Push" });
    expect((pushSwitch as HTMLInputElement).disabled).toBe(false);

    const disconnectButton = screen.getByRole("button", { name: "Ngắt kết nối" });
    fireEvent.click(disconnectButton);

    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", PUSH_CHANNEL_PATH, undefined));
    await waitFor(() => {
      expect((screen.getByRole("switch", { name: "Cảnh báo - Web Push" }) as HTMLInputElement).disabled).toBe(
        true,
      );
    });
  });
});

describe("NotificationSettings — Web Push permission denied (F-13)", () => {
  it("shows the localized Vietnamese permission-denied message in role=alert", async () => {
    vi.stubGlobal("PushManager", function FakePushManager() {});
    vi.stubGlobal("Notification", { requestPermission: vi.fn(async () => "denied" as const) });
    const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", { value: {}, configurable: true });
    try {
      renderSettings([
        route("GET", SETTINGS_PATH, () =>
          makeSettings({
            channels: {
              email: { connected: true, verified: true },
              telegram: { connected: false, available: false },
              push: { connected: false, available: true },
            },
          }),
        ),
        route("GET", PUSH_KEY_PATH, () => ({ publicKey: "test-vapid-public-key" })),
      ]);

      const connectButton = await screen.findByRole("button", { name: "Kết nối" });
      fireEvent.click(connectButton);

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Trình duyệt đã từ chối quyền thông báo.");
    } finally {
      vi.unstubAllGlobals();
      if (originalServiceWorker) {
        Object.defineProperty(navigator, "serviceWorker", originalServiceWorker);
      } else {
        Reflect.deleteProperty(navigator, "serviceWorker");
      }
    }
  });
});
