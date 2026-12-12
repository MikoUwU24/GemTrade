import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "./auth/test-utils";

const ME_PATH = "/auth/me";
const HOME_HEADING = "GemTrade — Toàn cảnh thị trường chứng khoán Việt Nam";
const SKELETON_LABEL = "Đang tải";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("IndexRoute", () => {
  it("renders a skeleton and does not render HomePage while session is loading", async () => {
    const meRequest = createDeferred<typeof SAMPLE_ME>();
    renderApp("/", [route("GET", ME_PATH, () => meRequest.promise)]);

    const skeleton = await screen.findByRole("main", { name: SKELETON_LABEL });
    expect(skeleton.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("heading", { name: HOME_HEADING })).toBeNull();
    expect(screen.queryByRole("region", { name: "Bản đồ nhiệt" })).toBeNull();
  });

  it("redirects to /dashboard without rendering HomePage when authenticated", async () => {
    const meRequest = createDeferred<typeof SAMPLE_ME>();
    const { router } = renderApp("/", [route("GET", ME_PATH, () => meRequest.promise)]);

    expect(await screen.findByRole("main", { name: SKELETON_LABEL })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: HOME_HEADING })).toBeNull();

    meRequest.resolve(SAMPLE_ME);

    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(screen.queryByRole("heading", { name: HOME_HEADING })).toBeNull();
  });

  it("renders HomePage when unauthenticated", async () => {
    const { router } = renderApp("/", [route("GET", ME_PATH, () => problem("UNAUTHENTICATED"))]);

    expect(await screen.findByRole("heading", { name: HOME_HEADING })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/");
    expect(screen.queryByRole("main", { name: SKELETON_LABEL })).toBeNull();
  });

  it("stays on the home page for a signed-in user who chose it (BR-118)", async () => {
    const { router } = renderApp("/", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", "/me/settings", () => ({ publicPerformance: false, startPage: "home", onboardingDone: true })),
    ]);

    expect(await screen.findByRole("heading", { name: HOME_HEADING })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/");
    expect(screen.queryByRole("link", { name: "Tạo tài khoản" })).toBeNull();
  });

  it("shows the sign-up invitation to guests (F-22)", async () => {
    renderApp("/", [route("GET", ME_PATH, () => problem("UNAUTHENTICATED"))]);
    expect(await screen.findByRole("link", { name: "Tạo tài khoản" })).toBeTruthy();
  });
});
