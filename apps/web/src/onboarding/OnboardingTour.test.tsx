import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME, type FakeRoute } from "../auth/test-utils";
import { TOUR_STEPS } from "./tour-steps";

const QUOTES = route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] }));
const SETTINGS = { publicPerformance: false, startPage: "dashboard", boardColumns: null };
const DONE_BODY = { body: { onboardingDone: true } };
const SETTINGS_PATH = "/me/settings";

function appRoutes(me: FakeRoute, onboardingDone: boolean): FakeRoute[] {
  return [
    me,
    QUOTES,
    route("GET", "/notifications/unread-count", () => ({ count: 0 })),
    route("GET", SETTINGS_PATH, () => ({ ...SETTINGS, onboardingDone })),
    route("PUT", SETTINGS_PATH, () => ({ ...SETTINGS, onboardingDone: true })),
  ];
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("onboarding tour (F-28, spec §6.3)", () => {
  it("shows once for a verified user who has not done it; Bỏ qua saves onboardingDone", async () => {
    const { send } = renderApp("/terms", appRoutes(route("GET", "/auth/me", () => SAMPLE_ME), false));
    const dialog = await screen.findByRole("dialog", { name: TOUR_STEPS[0]?.title });
    expect(dialog.textContent).toContain(`Bước 1/${String(TOUR_STEPS.length)}`);
    fireEvent.click(screen.getByRole("button", { name: "Bỏ qua" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("PUT", SETTINGS_PATH, DONE_BODY));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("finishing the last step also saves it", async () => {
    const { send } = renderApp("/terms", appRoutes(route("GET", "/auth/me", () => SAMPLE_ME), false));
    await screen.findByRole("dialog", { name: TOUR_STEPS[0]?.title });
    for (const step of TOUR_STEPS.slice(1)) {
      fireEvent.click(screen.getByRole("button", { name: "Tiếp" }));
      await screen.findByRole("dialog", { name: step.title });
    }
    fireEvent.click(screen.getByRole("button", { name: "Xong" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("PUT", SETTINGS_PATH, DONE_BODY));
  });

  it("stays hidden when done or for guests, and Xem lại hướng dẫn restarts it", async () => {
    renderApp("/terms", appRoutes(route("GET", "/auth/me", () => SAMPLE_ME), true));
    fireEvent.click(await screen.findByRole("button", { name: "Xem lại hướng dẫn" }));
    expect(await screen.findByRole("dialog", { name: TOUR_STEPS[0]?.title })).toBeTruthy();
    cleanup();
    const guest = renderApp("/terms", appRoutes(route("GET", "/auth/me", () => problem("UNAUTHENTICATED")), false));
    await screen.findByRole("link", { name: "Đăng nhập" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(guest.send).not.toHaveBeenCalledWith("GET", SETTINGS_PATH);
  });
});
