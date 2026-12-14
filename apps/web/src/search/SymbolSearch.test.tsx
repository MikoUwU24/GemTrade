import type { InstrumentsResponse } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApiClient } from "../api/client";
import { ApiProvider } from "../api/context";
import { createAppRouter } from "../router";

const DEBOUNCE_MS = 200;
const TYPING_GAP_MS = 50;
const SEARCH_LIMIT = 10;
const QUERY_FLUSH_MS = 10;
const EMPTY_TEXT = "Không có mã phù hợp";

const INSTRUMENTS: InstrumentsResponse = {
  instruments: [
    { symbol: "FPT", exchange: "HOSE", name: "FPT Corp", kind: "stock", priceScale: 0 },
    { symbol: "FPTS", exchange: "HOSE", name: "FPT Securities", kind: "stock", priceScale: 0 },
    { symbol: "FRT", exchange: "HOSE", name: "FRT Retail", kind: "stock", priceScale: 0 },
  ],
};

async function renderSearch(response: InstrumentsResponse = INSTRUMENTS) {
  const searchInstruments = vi.fn(async (): Promise<InstrumentsResponse> => response);
  const client: ApiClient = { send: vi.fn(), getBars: vi.fn(), searchInstruments };
  const router = createAppRouter({ history: createMemoryHistory({ initialEntries: ["/"] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={client}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  const input = await screen.findByRole("combobox");
  vi.useFakeTimers();
  return { input, router, searchInstruments };
}

const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
// Lets the resolved query reach React; TanStack Query notifies through its own timer.
const settle = () => advance(QUERY_FLUSH_MS);

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

it("calls searchInstruments exactly once, 200 ms after typing stops", async () => {
  const { input, searchInstruments } = await renderSearch();
  type(input, "fp");
  await advance(DEBOUNCE_MS - 1);
  expect(searchInstruments).not.toHaveBeenCalled();
  await advance(1);
  await settle();
  expect(searchInstruments).toHaveBeenCalledTimes(1);
  expect(searchInstruments).toHaveBeenCalledWith({ q: "fp", limit: SEARCH_LIMIT });
  expect(screen.getAllByRole("option")).toHaveLength(INSTRUMENTS.instruments.length);
});

it("collapses rapid typing into one call with the final value", async () => {
  const { input, searchInstruments } = await renderSearch();
  for (const value of ["f", "fp", "fpt"]) {
    type(input, value);
    await advance(TYPING_GAP_MS);
  }
  await advance(DEBOUNCE_MS);
  expect(searchInstruments).toHaveBeenCalledTimes(1);
  expect(searchInstruments).toHaveBeenCalledWith({ q: "fpt", limit: SEARCH_LIMIT });
});

it("navigates to the second result after Down, Down, Enter", async () => {
  const { input, router } = await renderSearch();
  type(input, "fp");
  await advance(DEBOUNCE_MS);
  await settle();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  expect(router.state.location.pathname).toBe("/symbol/FPTS");
});

it("closes the list on Escape", async () => {
  const { input } = await renderSearch();
  type(input, "fp");
  await advance(DEBOUNCE_MS);
  await settle();
  expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryAllByRole("option")).toHaveLength(0);
});

it("does not call the API for blank input", async () => {
  const { input, searchInstruments } = await renderSearch();
  type(input, "   ");
  await advance(DEBOUNCE_MS);
  await settle();
  expect(searchInstruments).not.toHaveBeenCalled();
  expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
});

it("shows the empty message when nothing matches", async () => {
  const { input } = await renderSearch({ instruments: [] });
  type(input, "zzz");
  await advance(DEBOUNCE_MS);
  await settle();
  expect(screen.getByText(EMPTY_TEXT)).toBeTruthy();
});

it("selects the exact symbol match on Enter even when it is not the first result", async () => {
  const reordered = [...INSTRUMENTS.instruments].reverse();
  const { input, router } = await renderSearch({ instruments: reordered });
  type(input, "fpt");
  await advance(DEBOUNCE_MS);
  await settle();
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  expect(router.state.location.pathname).toBe("/symbol/FPT");
});

it("selects the first result on Enter when no symbol matches the text exactly", async () => {
  const { input, router } = await renderSearch();
  type(input, "fp");
  await advance(DEBOUNCE_MS);
  await settle();
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  expect(router.state.location.pathname).toBe("/symbol/FPT");
});

it("does nothing on Enter when there are no results", async () => {
  const { input, router } = await renderSearch({ instruments: [] });
  type(input, "zzz");
  await advance(DEBOUNCE_MS);
  await settle();
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  expect(router.state.location.pathname).toBe("/");
});

const US_INSTRUMENTS: InstrumentsResponse = {
  instruments: [
    { symbol: "AAPLX", exchange: "NASDAQ", name: "Apple Tracker", kind: "stock", priceScale: 2 },
    { symbol: "AAPL.US", exchange: "NASDAQ", name: "Apple Inc.", kind: "stock", priceScale: 2 },
  ],
};

it("finds AAPL.US when typing root 'aapl', renders 'AAPL · NASDAQ', and navigates on Enter", async () => {
  const { input, router } = await renderSearch(US_INSTRUMENTS);
  type(input, "aapl");
  await advance(DEBOUNCE_MS);
  await settle();

  const options = screen.getAllByRole("option");
  expect(options[1]?.textContent).toContain("AAPL · NASDAQ");
  expect(options[1]?.querySelector(".ticker")?.textContent).toBe("AAPL");

  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  expect(router.state.location.pathname).toBe("/symbol/AAPL.US");
});

it("finds AAPL.US when typing 'AAPL.US', renders 'AAPL · NASDAQ', and navigates on Enter", async () => {
  const { input, router } = await renderSearch(US_INSTRUMENTS);
  type(input, "AAPL.US");
  await advance(DEBOUNCE_MS);
  await settle();

  const options = screen.getAllByRole("option");
  expect(options[1]?.textContent).toContain("AAPL · NASDAQ");

  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  expect(router.state.location.pathname).toBe("/symbol/AAPL.US");
});
