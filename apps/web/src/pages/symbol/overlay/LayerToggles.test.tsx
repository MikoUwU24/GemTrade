import { fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_CHART_LAYOUT } from "@gemtrade/contracts";
import { expect, it, vi } from "vitest";

import { LayerToggles } from "./LayerToggles";

it("changes the orders layer while preserving the other layers", () => {
  const onChange = vi.fn();
  render(<LayerToggles layers={DEFAULT_CHART_LAYOUT.layers} onChange={onChange} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Lệnh" }));
  expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_CHART_LAYOUT.layers, orders: false });
});
