import type { ChartOverlay, ChartLayout } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { buildOverlayDrawing } from "./overlay-render";

const ACCOUNT_ID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a11";
const ORDER_ID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a12";
const STOP_ID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a13";
const TAKE_ID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a14";
const layers: ChartLayout["layers"] = { cost: true, orders: true, fills: true, events: true, liquidation: true };
const candles = [{ time: "2030-03-04", open: 1_300, high: 1_305, low: 1_295, close: 1_302, volume: 100 }];
const overlay: ChartOverlay = {
  accountId: ACCOUNT_ID,
  position: { quantity: 1_000, avgPrice: 13_000 },
  pendingOrders: [{ id: ORDER_ID, side: "buy", type: "LO", limitPrice: 13_100, remainingQuantity: 100, status: "open", replaceable: true }],
  conditionalOrders: [
    { id: STOP_ID, side: "sell", kind: "stop_loss", triggerPrice: 12_900, limitPrice: null, quantity: 100, ocoGroupId: null },
    { id: TAKE_ID, side: "sell", kind: "take_profit", triggerPrice: 13_300, limitPrice: null, quantity: 100, ocoGroupId: null },
  ],
  fills: [], events: [], liquidationPrice: 12_000,
};

describe("buildOverlayDrawing", () => {
  it("shows Vietnamese labels and divides scaled prices once", () => {
    const drawing = buildOverlayDrawing({ overlay, layers, candles, priceScale: 1 });
    expect(drawing.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Giá vốn · 1.000", price: 1_300 }),
      expect.objectContaining({ label: "Mua LO · 100", price: 1_310 }),
      expect.objectContaining({ label: "Cắt lỗ · 100", price: 1_290 }),
      expect.objectContaining({ label: "Chốt lời · 100", price: 1_330 }),
      expect.objectContaining({ label: "Giá thanh lý ước tính", price: 1_200 }),
    ]));
  });

  it("hides both pending and conditional lines when orders layer is off", () => {
    const drawing = buildOverlayDrawing({ overlay, layers: { ...layers, orders: false }, candles, priceScale: 1 });
    expect(drawing.lines.map((line) => line.id)).not.toContain(ORDER_ID);
    expect(drawing.lines.map((line) => line.id)).not.toContain(STOP_ID);
    expect(drawing.lines.map((line) => line.id)).not.toContain(TAKE_ID);
  });

  it("places events on the first VN intraday candle and sorts markers before drawing", () => {
    const first = String(Date.parse("2030-03-04T02:00:00.000Z"));
    const second = String(Date.parse("2030-03-04T02:05:00.000Z"));
    const intraday = [{ ...candles[0]!, time: first }, { ...candles[0]!, time: second }];
    const drawing = buildOverlayDrawing({
      overlay: {
        ...overlay,
        fills: [{ barTs: "2030-03-04T02:06:00.000Z", side: "buy", quantity: 100, avgPrice: 13_100 }],
        events: [{ date: "2030-03-04", kind: "ex_date", title: "Ngày giao dịch không hưởng quyền" }],
      },
      layers, candles: intraday, priceScale: 1,
    });
    expect(drawing.markers.map((marker) => marker.time)).toEqual([first, second]);
    expect(drawing.markers[0]?.text).toBe("Ngày giao dịch không hưởng quyền");
  });
});

describe("buildOverlayDrawing conditional side label (FR1)", () => {
  it("labels buy-side conditionals with (mua) while keeping sell-side conditionals unlabelled", () => {
    const drawing = buildOverlayDrawing({
      overlay: {
        ...overlay,
        conditionalOrders: [
          { id: STOP_ID, side: "buy", kind: "stop_loss", triggerPrice: 13_200, limitPrice: null, quantity: 2, ocoGroupId: null },
          { id: TAKE_ID, side: "sell", kind: "take_profit", triggerPrice: 13_300, limitPrice: null, quantity: 100, ocoGroupId: null },
        ],
      },
      layers,
      candles,
      priceScale: 1,
    });
    expect(drawing.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: STOP_ID, label: "Cắt lỗ (mua) · 2", price: 1_320 }),
      expect.objectContaining({ id: TAKE_ID, label: "Chốt lời · 100", price: 1_330 }),
    ]));
  });
});
