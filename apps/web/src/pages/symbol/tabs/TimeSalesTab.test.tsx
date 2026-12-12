import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { route } from "../../../auth/test-utils";
import { TIME_SALES_POLL_MS } from "../../../foreign/foreign-api";
import { renderWithApi } from "./test-render";
import { TimeSalesTab } from "./TimeSalesTab";

const TS = Date.parse("2030-03-08T03:15:30.000Z");
const LIMITS = { ref: 47_000, ceil: 50_250, floor: 43_750 };
const CURRENT = "/market/trades/FPT?session=current";
const PREVIOUS = "/market/trades/FPT?session=previous";
const TAPE = {
  symbol: "FPT",
  session: "current",
  date: "2030-03-08",
  rows: [
    { ts: TS, price: 47_600, volume: 1200, side: "B" },
    { ts: TS, price: 46_500, volume: 300, side: "S" },
    { ts: TS, price: 50_250, volume: 10, side: "U" },
  ],
};

const TWO_CALLS = 2;
const THREE_PERIODS = 3;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  setVisibility("visible");
  vi.useRealTimers();
});

describe("TimeSalesTab (F-23, BR-126, BR-127)", () => {
  it("shows time, coloured price, volume and the source's side flag with the footer", async () => {
    renderWithApi(<TimeSalesTab symbol="FPT" priceScale={0} limits={LIMITS} />, [route("GET", CURRENT, () => TAPE)]);
    await advance(0);
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([
      ["10:15:30", "47.600", "1.200", "M"],
      ["10:15:30", "46.500", "300", "B"],
      ["10:15:30", "50.250", "10", "—"],
    ]);
    const prices = rows.map((row) => row.querySelectorAll("td")[1]?.className ?? "");
    expect(prices.map((name) => /text-(up|down|ceil)/.exec(name)?.[1])).toEqual(["up", "down", "ceil"]);
    expect(screen.getByText("Mua/bán chủ động theo cờ của nguồn")).toBeTruthy();
  });

  it("scales prices by priceScale and leaves the previous session uncoloured", async () => {
    renderWithApi(<TimeSalesTab symbol="FPT" priceScale={2} limits={{ ref: 4_700_000, ceil: 5_025_000, floor: 4_375_000 }} />, [
      route("GET", CURRENT, () => ({ ...TAPE, rows: [{ ts: TS, price: 4_760_000, volume: 100, side: "B" }] })),
      route("GET", PREVIOUS, () => ({ ...TAPE, session: "previous", date: "2030-03-07", rows: [{ ts: TS, price: 4_760_000, volume: 100, side: "B" }] })),
    ]);
    await advance(0);
    const priceCell = () => screen.getAllByRole("row")[1]?.querySelectorAll("td")[1];
    expect(priceCell()?.textContent).toBe("47.600,00");
    expect(priceCell()?.className).toContain("text-up");
    fireEvent.click(screen.getByRole("tab", { name: "Phiên trước" }));
    await advance(0);
    expect(priceCell()?.className).not.toMatch(/text-(up|down|ceil|floor|ref)/);
  });

  it("polls every 5 s for today only, and pauses while the browser tab is hidden", async () => {
    const { send } = renderWithApi(<TimeSalesTab symbol="FPT" priceScale={0} />, [
      route("GET", CURRENT, () => TAPE),
      route("GET", PREVIOUS, () => ({ ...TAPE, session: "previous", date: "2030-03-07" })),
    ]);
    await advance(0);
    await advance(TIME_SALES_POLL_MS);
    expect(send.mock.calls.filter(([, path]) => path === CURRENT)).toHaveLength(TWO_CALLS);

    setVisibility("hidden");
    await advance(TIME_SALES_POLL_MS * THREE_PERIODS);
    expect(send.mock.calls.filter(([, path]) => path === CURRENT)).toHaveLength(TWO_CALLS);
    setVisibility("visible");

    fireEvent.click(screen.getByRole("tab", { name: "Phiên trước" }));
    await advance(0);
    await advance(TIME_SALES_POLL_MS * THREE_PERIODS);
    expect(send.mock.calls.filter(([, path]) => path === PREVIOUS)).toHaveLength(1);
  });
});
