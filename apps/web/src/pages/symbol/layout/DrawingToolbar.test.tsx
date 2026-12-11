import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { createFakeDrawingLayer } from "../../../chart/fake-drawing-layer";
import { AdjustedDrawingBadges } from "./AdjustedDrawingBadges";
import { DrawingToolbar } from "./DrawingToolbar";

afterEach(cleanup);

it("starts a tool, removes selected drawings, and locks editing", () => {
  const layer = createFakeDrawingLayer();
  render(<DrawingToolbar layer={layer} />);
  fireEvent.click(screen.getByRole("button", { name: "Đường xu hướng" }));
  expect(layer.startTool).toHaveBeenCalledExactlyOnceWith("trend_line");
  fireEvent.click(screen.getByRole("button", { name: "Xóa hình đã chọn" }));
  expect(layer.removeSelected).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Khóa hình vẽ" }));
  expect(layer.setLocked).toHaveBeenCalledExactlyOnceWith(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Đường xu hướng" }).disabled).toBe(true);
});

it("formats adjustment dates for a Vietnamese chart", () => {
  render(<AdjustedDrawingBadges adjustedSince={{ drawing: "2030-02-01" }} />);
  expect(screen.getByText("trước điều chỉnh ngày 01/02/2030")).toBeTruthy();
});
