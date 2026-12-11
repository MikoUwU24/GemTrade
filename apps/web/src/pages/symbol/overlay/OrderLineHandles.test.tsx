import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { ChartSurface } from "../../../chart/surface";
import { OrderLineHandles } from "./OrderLineHandles";

const HANDLE_Y = 100;
const surface = {
  priceToY: () => HANDLE_Y,
  onViewportChange: () => () => undefined,
} as unknown as ChartSurface;
const pending = [{ id: "order-1", price: 25, label: "Mua LO · 100", style: "dashed" as const, tone: "buy" as const }];
afterEach(cleanup);

it("asks before cancelling a pending order and calls cancel once", () => {
  const cancelOrder = vi.fn();
  render(<OrderLineHandles surface={surface} lines={pending} pendingIds={["order-1"]} conditionalOrders={[]} onCancelOrder={cancelOrder} onCancelConditional={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Hủy Mua LO · 100" }));
  expect(screen.getByText("Hủy lệnh?")).toBeTruthy();
  expect(cancelOrder).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận hủy" }));
  expect(cancelOrder).toHaveBeenCalledExactlyOnceWith("order-1");
});

it("warns that cancelling an OCO leg cancels the pair", () => {
  const cancelConditional = vi.fn();
  render(<OrderLineHandles surface={surface} lines={[{ ...pending[0]!, id: "conditional-1", tone: "stop", ocoGroupId: "group-1" }]} pendingIds={[]} conditionalOrders={[{ id: "conditional-1", ocoGroupId: "group-1" }]} onCancelOrder={vi.fn()} onCancelConditional={cancelConditional} />);
  fireEvent.click(screen.getByRole("button", { name: "Hủy Mua LO · 100" }));
  expect(screen.getByText("Hủy cả cặp OCO?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận hủy" }));
  expect(cancelConditional).toHaveBeenCalledExactlyOnceWith("conditional-1");
});
