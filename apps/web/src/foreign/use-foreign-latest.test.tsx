import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../api/context";
import { createFakeClient, route } from "../auth/test-utils";
import { FOREIGN_POLL_MS, useForeignLatest } from "./use-foreign-latest";

const PATH = "/market/foreign/latest?symbols=FPT%2CVNM";
const SYMBOLS = ["FPT", "VNM"];
const TWICE = 2;
const FLOW = { symbol: "FPT", ts: 1, buyVolume: 1, buyValue: 1, sellVolume: 0, sellValue: 0, netVolume: 1, netValue: 1, roomRemaining: null };

function Probe() {
  const flows = useForeignLatest(SYMBOLS);
  return <span>{flows.size}</span>;
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useForeignLatest (F-23, R6)", () => {
  it("polls every 15 s and stops when unmounted", async () => {
    const fake = createFakeClient([route("GET", PATH, () => ({ items: [FLOW] }))]);
    const { unmount } = render(
      <ApiProvider client={fake.client}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Probe />
        </QueryClientProvider>
      </ApiProvider>,
    );
    await advance(0);
    expect(fake.send).toHaveBeenCalledTimes(1);
    await advance(FOREIGN_POLL_MS);
    expect(fake.send).toHaveBeenCalledTimes(TWICE);
    unmount();
    await advance(FOREIGN_POLL_MS * TWICE);
    expect(fake.send).toHaveBeenCalledTimes(TWICE);
  });
});
