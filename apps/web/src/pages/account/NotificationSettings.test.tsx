import type { NotificationSettings as NotificationSettingsDto } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../../api/context";
import { createFakeClient, problem, route, type FakeRoute } from "../../auth/test-utils";
import { NotificationSettings } from "./NotificationSettings";

const SETTINGS_PATH = "/notification-settings";
const SAVE_BUTTON = "Lưu cài đặt thông báo";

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
