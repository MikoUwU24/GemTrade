import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useUnlocked } from "./use-unlocked";

const NOW = Date.parse("2030-01-07T03:00:00.000Z");
const LOCK_MS = 2_300;
const JUST_BEFORE_MS = LOCK_MS - 1;

describe("useUnlocked", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is unlocked without a date and once the date has passed", () => {
    expect(renderHook(() => useUnlocked(null)).result.current).toBe(true);
    expect(renderHook(() => useUnlocked(new Date(NOW - 1).toISOString())).result.current).toBe(true);
  });

  it("unlocks by itself when the server's unlock time arrives", () => {
    const { result } = renderHook(() => useUnlocked(new Date(NOW + LOCK_MS).toISOString()));
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(JUST_BEFORE_MS); });
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current).toBe(true);
  });
});
