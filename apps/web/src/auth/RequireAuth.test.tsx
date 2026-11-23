import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { problem, renderApp, route, SAMPLE_ME } from "./test-utils";

const ME_PATH = "/auth/me";
const RESEND_PATH = "/auth/resend-verification";
const RESEND_LABEL = "Gửi lại email";
const SESSIONS_PATH = "/auth/sessions";
const unverifiedMe = () => ({ ...SAMPLE_ME, emailVerified: false });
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
    const { router } = renderApp("/account", [route("GET", ME_PATH, () => problem("UNAUTHENTICATED"))]);

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.search).toEqual({ next: "/account" });
  });
});

describe("RequireAuth when /auth/me fails", () => {
  it("shows a retry state instead of redirecting on a server error", async () => {
    let healthy = false;
    const { router } = renderApp("/account", [
      route("GET", ME_PATH, () => (healthy ? SAMPLE_ME : new ApiError({ status: 503, code: "INTERNAL" }))),
      route("GET", SESSIONS_PATH, noSessions),
    ]);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/account");
    healthy = true;
    fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    expect(await screen.findByText("Tài khoản")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/account");
  });
});

describe("VerifyEmailBanner", () => {
  it("prompts unverified users and resends on click", async () => {
    const { send } = renderApp("/account", [
      route("GET", ME_PATH, unverifiedMe),
      route("GET", SESSIONS_PATH, noSessions),
      route("POST", RESEND_PATH, () => ({ verificationEmail: "sent" })),
    ]);

    expect(await screen.findByText(/Hãy xác thực email/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEND_LABEL }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("POST", RESEND_PATH));
  });

  it("says the mail was sent when the API reports sent", async () => {
    renderApp("/account", [
      route("GET", ME_PATH, unverifiedMe),
      route("GET", SESSIONS_PATH, noSessions),
      route("POST", RESEND_PATH, () => ({ verificationEmail: "sent" })),
    ]);
    fireEvent.click(await screen.findByRole("button", { name: RESEND_LABEL }));
    expect(await screen.findByText("Đã gửi, hãy kiểm tra hộp thư.")).toBeTruthy();
  });

  it("admits the mail was not sent when the API reports failed", async () => {
    renderApp("/account", [
      route("GET", ME_PATH, unverifiedMe),
      route("GET", SESSIONS_PATH, noSessions),
      route("POST", RESEND_PATH, () => ({ verificationEmail: "failed" })),
    ]);
    fireEvent.click(await screen.findByRole("button", { name: RESEND_LABEL }));
    expect(await screen.findByText("Không gửi được email, thử lại sau 1 phút.")).toBeTruthy();
    expect(screen.queryByText("Đã gửi, hãy kiểm tra hộp thư.")).toBeNull();
  });

  it("shows the wait message on RESEND_TOO_SOON", async () => {
    renderApp("/account", [
      route("GET", ME_PATH, unverifiedMe),
      route("GET", SESSIONS_PATH, noSessions),
      route("POST", RESEND_PATH, () => new ApiError({ status: 429, code: "RESEND_TOO_SOON" })),
    ]);
    fireEvent.click(await screen.findByRole("button", { name: RESEND_LABEL }));
    expect(await screen.findByText("Vui lòng chờ 1 phút trước khi gửi lại email.")).toBeTruthy();
  });

  it("is hidden for verified users", async () => {
    renderApp("/account", [route("GET", ME_PATH, () => SAMPLE_ME), route("GET", SESSIONS_PATH, noSessions)]);
    await screen.findByText("Tài khoản");
    expect(screen.queryByText(/Hãy xác thực email/)).toBeNull();
  });
});
