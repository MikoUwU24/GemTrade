import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { problem, renderApp, route, SAMPLE_ME } from "../auth/test-utils";

const ME_PATH = "/auth/me";
const LOGOUT_PATH = "/auth/logout";
const LOGOUT_BUTTON = "Đăng xuất";
const HTTP_SERVER_ERROR = 500;

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("UserMenu", () => {
  it("logs out, shows the sign-in link and clears the cached identity", async () => {
    let isSignedIn = true;
    const { send, queryClient } = renderApp("/", [
      route("GET", ME_PATH, () => (isSignedIn ? SAMPLE_ME : problem("UNAUTHENTICATED"))),
      route("POST", LOGOUT_PATH, () => {
        isSignedIn = false;
      }),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: LOGOUT_BUTTON }));

    expect(await screen.findByText("Đăng nhập")).toBeTruthy();
    expect(send).toHaveBeenCalledWith("POST", LOGOUT_PATH, { body: undefined });
    expect(queryClient.getQueryData(["me"])).toBeNull();
  });

  it("shows an error when logout fails", async () => {
    renderApp("/", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("POST", LOGOUT_PATH, () => new ApiError({ status: HTTP_SERVER_ERROR, code: "INTERNAL" })),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: LOGOUT_BUTTON }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Không thể đăng xuất, thử lại."));
  });
});
