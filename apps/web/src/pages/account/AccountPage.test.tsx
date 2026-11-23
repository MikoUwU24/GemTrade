import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const ME_PATH = "/auth/me";
const SESSIONS_PATH = "/auth/sessions";
const ACCOUNT_PATH = "/auth/account";
const PASSWORD_LABEL = "Mật khẩu hiện tại";
const DELETE_BUTTON = "Xóa tài khoản";

const sessions = () => ({
  sessions: [
    { id: SESSION_ID, createdAt: "2026-11-01T00:00:00.000Z", lastSeenAt: "2026-11-02T00:00:00.000Z", userAgent: "Firefox", current: false },
  ],
});
const signedIn = () => SAMPLE_ME;

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AccountPage", () => {
  it("lists sessions and signs one out", async () => {
    const { send } = renderApp("/account", [
      route("GET", ME_PATH, signedIn),
      route("GET", SESSIONS_PATH, sessions),
      route("DELETE", `${SESSIONS_PATH}/${SESSION_ID}`, () => undefined),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Đăng xuất Firefox" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", `${SESSIONS_PATH}/${SESSION_ID}`));
  });

  it("explains the nickname cooldown in Vietnamese", async () => {
    renderApp("/account", [
      route("GET", ME_PATH, signedIn),
      route("GET", SESSIONS_PATH, sessions),
      route("PATCH", ME_PATH, () => problem("NICKNAME_CHANGE_TOO_SOON")),
    ]);

    await screen.findByDisplayValue("an");
    fireEvent.change(screen.getByLabelText("Biệt danh"), { target: { value: "binh" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));

    expect(await screen.findByText("Biệt danh chỉ được đổi 1 lần trong 30 ngày.")).toBeTruthy();
  });

  it("shows a wrong-password error when deleting the account", async () => {
    renderApp("/account", [
      route("GET", ME_PATH, signedIn),
      route("GET", SESSIONS_PATH, sessions),
      route("DELETE", ACCOUNT_PATH, () => problem("INVALID_PASSWORD")),
    ]);

    fireEvent.change(await screen.findByLabelText(PASSWORD_LABEL), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: DELETE_BUTTON }));

    expect(await screen.findByText("Mật khẩu không đúng")).toBeTruthy();
  });

  it("deletes the account, refreshes identity and leaves for the home page", async () => {
    let deleted = false;
    const { router, queryClient } = renderApp("/account", [
      route("GET", ME_PATH, () => (deleted ? problem("UNAUTHENTICATED") : SAMPLE_ME)),
      route("GET", SESSIONS_PATH, sessions),
      route("DELETE", ACCOUNT_PATH, () => {
        deleted = true;
      }),
    ]);

    fireEvent.change(await screen.findByLabelText(PASSWORD_LABEL), { target: { value: "right-password" } });
    queryClient.setQueryData(["watchlists"], ["stale"]);
    fireEvent.click(screen.getByRole("button", { name: DELETE_BUTTON }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await waitFor(() => expect(queryClient.getQueryData(["me"])).toBeNull());
    expect(queryClient.getQueryData(["watchlists"])).toBeUndefined();
    expect(queryClient.getQueryState(["sessions"])).toBeUndefined();
  });
});
