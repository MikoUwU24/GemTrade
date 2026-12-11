import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ChartTypeToggle } from "./ChartTypeToggle";

it("offers all four chart types and selects Heikin-Ashi", () => {
  const update = vi.fn();
  render(<ChartTypeToggle chartType="candle" onChange={update} />);
  for (const label of ["Nến", "Đường", "Vùng", "Heikin-Ashi"]) {
    expect(screen.getByRole("radio", { name: label })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("radio", { name: "Heikin-Ashi" }));
  expect(update).toHaveBeenCalledExactlyOnceWith("heikin_ashi");
});
