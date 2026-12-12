import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PublicPerformanceToggle on /account", () => {
  it("toggles 'Công khai hiệu suất' and sends PUT /me/settings with { publicPerformance: true/false }", async () => {
    let publicPerformance = false;
    const { send } = renderApp("/account", [
      route("GET", "/auth/me", () => SAMPLE_ME),
      route("GET", "/auth/sessions", () => ({ sessions: [] })),
      route("GET", "/notifications/unread-count", () => ({ count: 0 })),
      route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
      route("GET", "/me/settings", () => ({ publicPerformance, startPage: "dashboard", onboardingDone: true })),
      route("PUT", "/me/settings", (options) => {
        publicPerformance = (options?.body as { publicPerformance: boolean }).publicPerformance;
        return { publicPerformance, startPage: "dashboard" };
      }),
    ]);

    const toggle = (await screen.findByRole("switch", { name: "Công khai hiệu suất" })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("PUT", "/me/settings", { body: { publicPerformance: true } });
    });
    await waitFor(() => expect(toggle.checked).toBe(true));

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("PUT", "/me/settings", { body: { publicPerformance: false } });
    });
    await waitFor(() => expect(toggle.checked).toBe(false));
  });
});
