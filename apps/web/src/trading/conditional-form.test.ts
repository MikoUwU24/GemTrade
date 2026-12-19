import type { Order, TradingInfo } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import {
  buildConditionalBody,
  buildExits,
  conditionalStatusLabel,
  conditionalSubmitErrorMessage,
  EMPTY_EXIT_LEG,
  EMPTY_EXITS,
} from "./conditional-form";

const STOCK_INFO: Pick<TradingInfo, "priceScale" | "tickSizes" | "lotSize"> = {
  priceScale: 0,
  lotSize: 100,
  tickSizes: [
    { minPrice: 0, tick: 10 },
    { minPrice: 10_000, tick: 50 },
    { minPrice: 50_000, tick: 100 },
  ],
};

const FUTURES_INFO: Pick<TradingInfo, "priceScale" | "tickSizes" | "lotSize"> = {
  priceScale: 1,
  lotSize: 1,
  tickSizes: [{ minPrice: 0, tick: 1 }],
};

describe("buildConditionalBody board lot (F-26)", () => {
  it("rejects 1.050 shares when the board lot is 100", () => {
    const result = buildConditionalBody({
      clientRequestId: "req-lot",
      symbol: "FPT",
      side: "sell",
      quantityText: "1.050",
      exits: { ...EMPTY_EXITS, stopLoss: { enabled: true, triggerText: "44.500", orderType: "MKT", limitText: "" } },
      info: STOCK_INFO,
    });
    expect(result).toEqual({ ok: false, errors: ["Khối lượng phải là bội số của 100."] });
  });
});

describe("buildConditionalBody (F-26)", () => {
  it("reads vi-VN prices and quantities: 44.500 → 44500, 1.000 → 1000", () => {
    const result = buildConditionalBody({
      clientRequestId: "req-1",
      symbol: "FPT",
      side: "sell",
      quantityText: "1.000",
      exits: { ...EMPTY_EXITS, stopLoss: { enabled: true, triggerText: "44.500", orderType: "LO", limitText: "44.400" } },
      info: STOCK_INFO,
    });
    expect(result).toEqual({
      ok: true,
      value: {
        clientRequestId: "req-1",
        symbol: "FPT",
        quantity: 1000,
        stopLoss: { triggerPrice: 44_500, orderType: "LO", limitPrice: 44_400 },
      },
    });
  });

  it("refuses an OCO whose stop-loss is not below the take-profit, in Vietnamese", () => {
    const result = buildExits(
      {
        stopLoss: { ...EMPTY_EXIT_LEG, enabled: true, triggerText: "46.000" },
        takeProfit: { ...EMPTY_EXIT_LEG, enabled: true, triggerText: "45.000" },
      },
      STOCK_INFO,
      "sell",
    );
    expect(result).toEqual({ ok: false, errors: ["Giá cắt lỗ phải thấp hơn giá chốt lời."] });
  });

  it("refuses a trigger off the 50 đ tick with the shared trading-core rule", () => {
    const result = buildExits(
      { ...EMPTY_EXITS, takeProfit: { ...EMPTY_EXIT_LEG, enabled: true, triggerText: "44.510" } },
      STOCK_INFO,
      "sell",
    );
    expect(result).toEqual({ ok: false, errors: ["Giá kích hoạt hoặc giá đặt không đúng bước giá."] });
  });

  it("asks for at least one leg and a valid quantity", () => {
    const result = buildConditionalBody({ clientRequestId: "r", symbol: "FPT", side: "sell", quantityText: "abc", exits: EMPTY_EXITS, info: STOCK_INFO });
    expect(result).toEqual({
      ok: false,
      errors: ["Khối lượng không hợp lệ.", "Nhập ít nhất một giá cắt lỗ hoặc chốt lời."],
    });
  });
});

describe("buildExits by side (FRF6)", () => {
  it("accepts a closing-buy OCO with stop 1.320,0 above take 1.280,0 for a futures contract (FRF6)", () => {
    const exits = {
      stopLoss: { enabled: true, triggerText: "1.320,0", orderType: "MKT" as const, limitText: "" },
      takeProfit: { enabled: true, triggerText: "1.280,0", orderType: "MKT" as const, limitText: "" },
    };
    expect(buildExits(exits, FUTURES_INFO, "buy")).toEqual({
      ok: true,
      value: { stopLoss: { triggerPrice: 13_200, orderType: "MKT" }, takeProfit: { triggerPrice: 12_800, orderType: "MKT" } },
    });
    expect(buildExits(exits, FUTURES_INFO, "sell")).toMatchObject({ ok: false });
  });

  it("refuses a closing-buy OCO whose stop-loss is not above take-profit, in Vietnamese", () => {
    const result = buildExits(
      {
        stopLoss: { ...EMPTY_EXIT_LEG, enabled: true, triggerText: "1.280,0" },
        takeProfit: { ...EMPTY_EXIT_LEG, enabled: true, triggerText: "1.320,0" },
      },
      FUTURES_INFO,
      "buy",
    );
    expect(result).toEqual({ ok: false, errors: ["Giá cắt lỗ phải cao hơn giá chốt lời."] });
  });
});

describe("buildConditionalBody omits side (FR1)", () => {
  it("omits side from the conditional create body even for closing-buy futures (FR1)", () => {
    const result = buildConditionalBody({
      clientRequestId: "req-fut",
      symbol: "VN30F1M",
      side: "buy",
      quantityText: "2",
      exits: {
        stopLoss: { enabled: true, triggerText: "1.320,0", orderType: "MKT", limitText: "" },
        takeProfit: { enabled: true, triggerText: "1.280,0", orderType: "MKT", limitText: "" },
      },
      info: FUTURES_INFO,
    });
    expect(result).toEqual({
      ok: true,
      value: {
        clientRequestId: "req-fut",
        symbol: "VN30F1M",
        quantity: 2,
        stopLoss: { triggerPrice: 13_200, orderType: "MKT" },
        takeProfit: { triggerPrice: 12_800, orderType: "MKT" },
      },
    });
  });
});

describe("conditionalSubmitErrorMessage & conditionalStatusLabel", () => {
  it("maps CONDITIONAL_OCO_ORDER by closing side and delegates other errors", () => {
    const ocoError = new ApiError({ status: 422, code: "CONDITIONAL_OCO_ORDER" });
    expect(conditionalSubmitErrorMessage(ocoError, "buy")).toBe("Giá cắt lỗ phải cao hơn giá chốt lời.");
    expect(conditionalSubmitErrorMessage(ocoError, "sell")).toBe("Giá cắt lỗ phải thấp hơn giá chốt lời.");
    expect(conditionalSubmitErrorMessage(new ApiError({ status: 422, code: "CONDITIONAL_LIMIT_REACHED" }), "buy")).toContain(
      "Đã đạt tối đa 50 lệnh điều kiện đang chờ",
    );
  });

  it("distinguishes buy and sell unfilled parent orders in conditionalStatusLabel", () => {
    const conditionalOrder = { status: "active" as const, parentOrderId: "p-1", rejectCode: null };
    const buyParent: Pick<Order, "id" | "filledQuantity" | "side"> = { id: "p-1", filledQuantity: 0, side: "buy" };
    const sellParent: Pick<Order, "id" | "filledQuantity" | "side"> = { id: "p-1", filledQuantity: 0, side: "sell" };
    expect(conditionalStatusLabel(conditionalOrder, [buyParent])).toBe("Chờ lệnh mua khớp");
    expect(conditionalStatusLabel(conditionalOrder, [sellParent])).toBe("Chờ lệnh bán khớp");
  });
});
