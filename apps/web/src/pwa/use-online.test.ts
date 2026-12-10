import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOnline } from "./use-online";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function goOffline(): void {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  window.dispatchEvent(new Event("offline"));
}

function goOnline(): void {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
}

describe("useOnline (BR-145)", () => {
  it("follows the browser's offline and online events", () => {
    const { result } = renderHook(() => useOnline());
    expect(result.current).toBe(true);

    act(goOffline);
    expect(result.current).toBe(false);

    act(goOnline);
    expect(result.current).toBe(true);
  });
});
