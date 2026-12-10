import { describe, expect, it, vi } from "vitest";
import { registerServiceWorker, SERVICE_WORKER_URL } from "./register-sw";

function fakeNavigator() {
  const registration = { scope: "/" } as ServiceWorkerRegistration;
  const register = vi.fn(async () => registration);
  return { navigator: { serviceWorker: { register } }, register, registration };
}

describe("registerServiceWorker (F-28)", () => {
  it("does nothing when disabled (dev server)", () => {
    const { navigator, register } = fakeNavigator();

    expect(registerServiceWorker({ enabled: false, navigator })).toBeUndefined();
    expect(register).not.toHaveBeenCalled();
  });

  it("does nothing when the browser has no service workers", () => {
    expect(registerServiceWorker({ enabled: true, navigator: {} })).toBeUndefined();
  });

  it("registers /sw.js once for the whole origin, however often it is called", async () => {
    const { navigator, register, registration } = fakeNavigator();

    const first = registerServiceWorker({ enabled: true, navigator });
    const second = registerServiceWorker({ enabled: true, navigator });

    await expect(first).resolves.toBe(registration);
    expect(second).toBe(first);
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith(SERVICE_WORKER_URL, { scope: "/" });
  });
});
