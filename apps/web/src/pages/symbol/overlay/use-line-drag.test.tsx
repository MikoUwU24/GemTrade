import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { ChartSurface } from "../../../chart/surface";
import { useLineDrag } from "./use-line-drag";

const TICKS = [{ minPrice: 0, tick: 50 }];
const PRICE_DIVISOR = 100;
const PRICE_SCALE = 2;
const START_Y = 445;
const END_Y = 446.2;
const EXPECTED_PRICE = 44_600;
const surface = { yToPrice: (y: number) => y } as ChartSurface;
const oldPrice = 44_500;
const line = { id: "order", price: oldPrice / PRICE_DIVISOR, label: "Mua LO", style: "dashed" as const, tone: "buy" as const };
const eventAt = (y: number) => ({ clientY: y, currentTarget: { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() } }) as never;

it("snaps the preview to the instrument tick and drops only a changed price", () => {
  const onDrop = vi.fn();
  const { result } = renderHook(() => useLineDrag({ surface, line, tickTable: TICKS, priceScale: PRICE_SCALE, onDrop }));
  act(() => result.current.onPointerDown(eventAt(START_Y)));
  act(() => result.current.onPointerMove(eventAt(END_Y)));
  expect(result.current.previewPrice).toBe(EXPECTED_PRICE);
  act(() => result.current.onPointerUp(eventAt(END_Y)));
  expect(onDrop).toHaveBeenCalledExactlyOnceWith(EXPECTED_PRICE);
  act(() => result.current.onPointerDown(eventAt(START_Y)));
  act(() => result.current.onPointerUp(eventAt(START_Y)));
  expect(onDrop).toHaveBeenCalledTimes(1);
});
