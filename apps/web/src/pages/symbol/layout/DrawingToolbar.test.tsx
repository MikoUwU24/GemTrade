import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { createFakeDrawingLayer } from "../../../chart/fake-drawing-layer";
import { AdjustedDrawingBadges } from "./AdjustedDrawingBadges";
import { DrawingToolbar } from "./DrawingToolbar";

afterEach(cleanup);

it("starts a tool, removes selected drawings, and locks editing", () => {
  const layer = createFakeDrawingLayer();
  render(<DrawingToolbar layer={layer} drawingCount={3} />);
  expect(screen.getByTestId("drawing-count").textContent).toBe("3 hình vẽ");
  fireEvent.click(screen.getByRole("button", { name: "Đường xu hướng" }));
  expect(layer.startTool).toHaveBeenCalledExactlyOnceWith("trend_line");
  fireEvent.click(screen.getByRole("button", { name: "Xóa hình đã chọn" }));
  expect(layer.removeSelected).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Khóa hình vẽ" }));
  expect(layer.setLocked).toHaveBeenCalledExactlyOnceWith(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Đường xu hướng" }).disabled).toBe(true);
});

it("positions a Vietnamese adjustment date at the affected drawing's anchor", () => {
  const time = "2030-03-04";
  const price = 44_500;
  const x = 85;
  const y = 120;
  render(<AdjustedDrawingBadges adjustedSince={{ drawing: "2030-02-01" }}
    drawings={[{ id: "drawing", kind: "text", drawnAt: "2030-01-04T02:00:00.000Z",
      points: [{ time: "2030-03-03T17:00:00.000Z", price }], style: { color: "#115588", width: 1 } }]}
    candles={[{ time, open: price, high: price, low: price, close: price, volume: 100 }]}
    surface={{
      timeToX: (key) => key === time ? x : null,
      priceToY: (value) => value === price ? y : null,
      onViewportChange: () => () => undefined,
    }} />);
  const badge = screen.getByText("trước điều chỉnh ngày 01/02/2030");
  expect(badge.style.left).toBe(`${x}px`);
  expect(badge.style.top).toBe(`${y}px`);
});
