import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { problem, renderApp, route, SAMPLE_ME } from "../auth/test-utils";

const ME_PATH = "/auth/me";
const LOGOUT_PATH = "/auth/logout";
const PUSH_CHANNEL_PATH = "/notification-channels/push";
const SAMPLE_PUSH_ENDPOINT = "https://fcm.googleapis.com/fcm/send/device-1";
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
    const { send, queryClient } = renderApp("/market", [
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
    renderApp("/market", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("POST", LOGOUT_PATH, () => new ApiError({ status: HTTP_SERVER_ERROR, code: "INTERNAL" })),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: LOGOUT_BUTTON }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Không thể đăng xuất, thử lại."));
  });
});

function installMockPushSubscription(endpoint: string): {
  readonly unsubscribe: ReturnType<typeof vi.fn>;
  readonly restore: () => void;
} {
  const unsubscribe = vi.fn().mockResolvedValue(true);
  const originalSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
  const originalPushManager = Object.getOwnPropertyDescriptor(window, "PushManager");

  Object.defineProperty(window, "PushManager", { value: function PushManager() {}, configurable: true });
  Object.defineProperty(navigator, "serviceWorker", {
    value: {
      getRegistration: vi.fn().mockResolvedValue({
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue({ endpoint, unsubscribe }),
        },
      }),
    },
    configurable: true,
  });

  const restore = () => {
    if (originalSw) Object.defineProperty(navigator, "serviceWorker", originalSw);
    else Reflect.deleteProperty(navigator, "serviceWorker");
    if (originalPushManager) Object.defineProperty(window, "PushManager", originalPushManager);
    else Reflect.deleteProperty(window, "PushManager");
  };
  return { unsubscribe, restore };
}

describe("UserMenu Web Push cleanup on logout (R12)", () => {
  it("unsubscribes active Web Push subscription before calling logout", async () => {
    let isSignedIn = true;
    const callOrder: string[] = [];
    const { unsubscribe, restore } = installMockPushSubscription(SAMPLE_PUSH_ENDPOINT);
    try {
      const { send } = renderApp("/market", [
        route("GET", ME_PATH, () => (isSignedIn ? SAMPLE_ME : problem("UNAUTHENTICATED"))),
        route("DELETE", PUSH_CHANNEL_PATH, () => {
          callOrder.push("delete-push");
        }),
        route("POST", LOGOUT_PATH, () => {
          callOrder.push("logout");
          isSignedIn = false;
        }),
      ]);

      fireEvent.click(await screen.findByRole("button", { name: LOGOUT_BUTTON }));

      expect(await screen.findByText("Đăng nhập")).toBeTruthy();
      expect(send).toHaveBeenCalledWith("DELETE", PUSH_CHANNEL_PATH, {
        body: { endpoint: SAMPLE_PUSH_ENDPOINT },
      });
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(callOrder).toEqual(["delete-push", "logout"]);
    } finally {
      restore();
    }
  });

  it("still completes logout when DELETE /notification-channels/push fails", async () => {
    let isSignedIn = true;
    const { unsubscribe, restore } = installMockPushSubscription(SAMPLE_PUSH_ENDPOINT);
    try {
      renderApp("/market", [
        route("GET", ME_PATH, () => (isSignedIn ? SAMPLE_ME : problem("UNAUTHENTICATED"))),
        route("DELETE", PUSH_CHANNEL_PATH, () => new ApiError({ status: HTTP_SERVER_ERROR, code: "INTERNAL" })),
        route("POST", LOGOUT_PATH, () => {
          isSignedIn = false;
        }),
      ]);

      fireEvent.click(await screen.findByRole("button", { name: LOGOUT_BUTTON }));

      expect(await screen.findByText("Đăng nhập")).toBeTruthy();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });
});
