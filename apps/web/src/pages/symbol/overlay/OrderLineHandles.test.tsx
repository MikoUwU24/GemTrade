import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ApiError } from "../../../api/client";
import type { ChartSurface } from "../../../chart/surface";
import { OrderLineHandles } from "./OrderLineHandles";

const HANDLE_Y = 100;
const FUTURES_PRICE = 1300;
const FUTURES_DRAG_UP = 1310;
const FUTURES_SCALED_UP = 13_100;
const FUTURES_DRAG_DOWN = 1270;
const surface = {
  priceToY: () => HANDLE_Y,
  yToPrice: (y: number) => y,
  onViewportChange: () => () => undefined,
} as unknown as ChartSurface;
const pending = [{ id: "order-1", price: 25, label: "Mua LO · 100", style: "dashed" as const, tone: "buy" as const }];
const DRAG_Y = 30;
const pointer = (target: Element, phase: "down" | "move" | "up", y: number) =>
  fireEvent(target, new MouseEvent(`pointer${phase}`, { bubbles: true, clientY: y }));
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
  render(<OrderLineHandles surface={surface} lines={[{ ...pending[0]!, id: "conditional-1", tone: "stop", ocoGroupId: "group-1" }]} pendingIds={[]} conditionalOrders={[{ id: "conditional-1", ocoGroupId: "group-1", side: "sell" }]} onCancelOrder={vi.fn()} onCancelConditional={cancelConditional} />);
  fireEvent.click(screen.getByRole("button", { name: "Hủy Mua LO · 100" }));
  expect(screen.getByText("Hủy cả cặp OCO?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận hủy" }));
  expect(cancelConditional).toHaveBeenCalledExactlyOnceWith("conditional-1");
});

it("RF5: drag waits for confirmation, cancel sends nothing, confirm sends once, and 422 restores the line", async () => {
  const fetchSpy = vi.fn().mockRejectedValue(new ApiError({ status: 422, code: "ORDER_PRICE_TICK_INVALID" }));
  const replace = async (id: string, price: number) => { await fetchSpy(`/accounts/a/orders/${id}/replace`, { limitPrice: price, clientOrderId: "new-id" }); };
  render(<OrderLineHandles surface={surface} lines={pending} pendingIds={["order-1"]} conditionalOrders={[]}
    onCancelOrder={vi.fn()} onCancelConditional={vi.fn()} replaceableIds={["order-1"]}
    // eslint-disable-next-line react/jsx-no-bind -- This test spy must observe the request that the dialog gates.
    tickTable={[{ minPrice: 0, tick: 1 }]} priceScale={0} onReplaceOrder={replace} />);
  const handle = screen.getByRole("button", { name: "Kéo Mua LO · 100" });
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();
  pointer(handle, "down", pending[0]!.price);
  pointer(handle, "move", DRAG_Y);
  pointer(handle, "up", DRAG_Y);
  expect(screen.getByText("Đổi giá 25 thành 30?")).toBeTruthy();
  expect(fetchSpy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Không" }));
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(handle.parentElement?.style.top).toBe("100px");
  pointer(handle, "down", pending[0]!.price);
  pointer(handle, "up", DRAG_Y);
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận" }));
  expect(fetchSpy).toHaveBeenCalledExactlyOnceWith("/accounts/a/orders/order-1/replace", { limitPrice: DRAG_Y, clientOrderId: "new-id" });
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Giá đặt không đúng bước giá quy định.");
  expect(handle.parentElement?.style.top).toBe("100px");
});

it("does not render a drag handle for a non-replaceable line", () => {
  render(<OrderLineHandles surface={surface} lines={pending} pendingIds={["order-1"]} conditionalOrders={[]}
    onCancelOrder={vi.fn()} onCancelConditional={vi.fn()} replaceableIds={[]} tickTable={[{ minPrice: 0, tick: 1 }]} />);
  expect(screen.queryByRole("button", { name: "Kéo Mua LO · 100" })).toBeNull();
});

it("converts viewport pointer coordinates relative to the chart container", () => {
  const replace = vi.fn().mockResolvedValue(undefined);
  render(<OrderLineHandles surface={surface} lines={pending} pendingIds={["order-1"]} conditionalOrders={[]}
    onCancelOrder={vi.fn()} onCancelConditional={vi.fn()} replaceableIds={["order-1"]}
    tickTable={[{ minPrice: 0, tick: 1 }]} onReplaceOrder={replace} />);
  const handle = screen.getByRole("button", { name: "Kéo Mua LO · 100" });
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();
  const CHART_TOP = 200;
  if (handle.parentElement?.parentElement) {
    handle.parentElement.parentElement.getBoundingClientRect = () => ({ top: CHART_TOP }) as DOMRect;
  }
  pointer(handle, "down", CHART_TOP + pending[0]!.price);
  pointer(handle, "up", CHART_TOP + DRAG_Y);
  expect(screen.getByText("Đổi giá 25 thành 30?")).toBeTruthy();
});

it("formats scaled prices at priceScale=1 and passes scaled integer to replace", async () => {
  const replace = vi.fn().mockResolvedValue(undefined);
  const futuresLine = [{ id: "cond-fut", price: FUTURES_PRICE, label: "Cắt lỗ (mua) · 2", style: "dashed" as const, tone: "stop" as const }];
  render(
    <OrderLineHandles
      surface={surface}
      lines={futuresLine}
      pendingIds={[]}
      conditionalOrders={[{ id: "cond-fut", ocoGroupId: null, side: "buy" }]}
      onCancelOrder={vi.fn()}
      onCancelConditional={vi.fn()}
      replaceableIds={["cond-fut"]}
      tickTable={[{ minPrice: 0, tick: 1 }]}
      priceScale={1}
      onReplaceConditional={replace}
    />,
  );
  const handle = screen.getByRole("button", { name: "Kéo Cắt lỗ (mua) · 2" });
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();
  pointer(handle, "down", FUTURES_PRICE);
  pointer(handle, "up", FUTURES_DRAG_UP);
  expect(screen.getByText("Đổi giá 1.300,0 thành 1.310,0?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận" }));
  expect(replace).toHaveBeenCalledExactlyOnceWith("cond-fut", FUTURES_SCALED_UP);
});

it("shows buy-side OCO error when dragging a buy conditional receives 422 CONDITIONAL_OCO_ORDER", async () => {
  const replace = vi.fn().mockRejectedValue(new ApiError({ status: 422, code: "CONDITIONAL_OCO_ORDER" }));
  const buyCondLine = [{ id: "cond-buy", price: FUTURES_PRICE, label: "Cắt lỗ (mua) · 2", style: "dashed" as const, tone: "stop" as const }];
  render(
    <OrderLineHandles
      surface={surface}
      lines={buyCondLine}
      pendingIds={[]}
      conditionalOrders={[{ id: "cond-buy", ocoGroupId: "group-1", side: "buy" }]}
      onCancelOrder={vi.fn()}
      onCancelConditional={vi.fn()}
      replaceableIds={["cond-buy"]}
      tickTable={[{ minPrice: 0, tick: 1 }]}
      priceScale={1}
      onReplaceConditional={replace}
    />,
  );
  const handle = screen.getByRole("button", { name: "Kéo Cắt lỗ (mua) · 2" });
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();
  pointer(handle, "down", FUTURES_PRICE);
  pointer(handle, "up", FUTURES_DRAG_DOWN);
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Giá cắt lỗ phải cao hơn giá chốt lời.");
});
