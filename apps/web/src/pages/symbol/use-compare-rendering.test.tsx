import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useCompareRendering } from "./use-compare-rendering";

const first = "2030-03-04";
const second = "2030-03-05";
const rows = [
  { time: first, open: 20, high: 20, low: 20, close: 20, volume: 1_000 },
  { time: second, open: 40, high: 40, low: 40, close: 40, volume: 1_000 },
];

it("recalculates the main and compare lines when panning changes the first visible candle", () => {
  let from = first;
  let notify = () => {};
  const setCompare = vi.fn();
  const surface = {
    setCompare,
    firstVisibleTime: () => from,
    onViewportChange: (listener: () => void) => { notify = listener; return () => {}; },
  };
  renderHook(() => useCompareRendering(surface, { symbol: "FPT", candles: rows }, [{ symbol: "VNINDEX", candles: rows }]));
  expect(setCompare).toHaveBeenLastCalledWith(["FPT", "VNINDEX"].map((symbol) => ({
    symbol, points: [{ time: first, value: 0 }, { time: second, value: 1 }],
  })));
  from = second;
  act(() => notify());
  expect(setCompare).toHaveBeenLastCalledWith(["FPT", "VNINDEX"].map((symbol) => ({
    symbol, points: [{ time: first, value: -0.5 }, { time: second, value: 0 }],
  })));
});
