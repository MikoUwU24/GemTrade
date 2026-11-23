import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "./test-utils";

const noSessions = () => ({ sessions: [] });

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RequireAuth", () => {
  it("redirects to /login?next=/account when nobody is signed in", async () => {
    const { router } = renderApp("/account", [route("GET", "/auth/me", () => problem("UNAUTHENTICATED"))]);

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.search).toEqual({ next: "/account" });
  });
});

describe("VerifyEmailBanner", () => {
  it("prompts unverified users and resends on click", async () => {
    const { send } = renderApp("/account", [
      route("GET", "/auth/me", () => ({ ...SAMPLE_ME, emailVerified: false })),
      route("GET", "/auth/sessions", noSessions),
      route("POST", "/auth/resend-verification", () => undefined),
    ]);

    expect(await screen.findByText(/Hãy xác thực email/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Gửi lại email" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("POST", "/auth/resend-verification", { body: undefined }));
  });

  it("is hidden for verified users", async () => {
    renderApp("/account", [route("GET", "/auth/me", () => SAMPLE_ME), route("GET", "/auth/sessions", noSessions)]);
    await screen.findByText("Tài khoản");
    expect(screen.queryByText(/Hãy xác thực email/)).toBeNull();
  });
});
