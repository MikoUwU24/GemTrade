import type { TradingInfo } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { buildConditionalBody, buildExits, EMPTY_EXIT_LEG, EMPTY_EXITS } from "./conditional-form";

const STOCK_INFO: Pick<TradingInfo, "priceScale" | "tickSizes" | "lotSize"> = {
  priceScale: 0,
  lotSize: 100,
  tickSizes: [
    { minPrice: 0, tick: 10 },
    { minPrice: 10_000, tick: 50 },
    { minPrice: 50_000, tick: 100 },
  ],
};

describe("buildConditionalBody board lot (F-26)", () => {
  it("rejects 1.050 shares when the board lot is 100", () => {
    const result = buildConditionalBody({
      clientRequestId: "req-lot",
      symbol: "FPT",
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
    );
    expect(result).toEqual({ ok: false, errors: ["Giá cắt lỗ phải thấp hơn giá chốt lời."] });
  });

  it("refuses a trigger off the 50 đ tick with the shared trading-core rule", () => {
    const result = buildExits({ ...EMPTY_EXITS, takeProfit: { ...EMPTY_EXIT_LEG, enabled: true, triggerText: "44.510" } }, STOCK_INFO);
    expect(result).toEqual({ ok: false, errors: ["Giá kích hoạt hoặc giá đặt không đúng bước giá."] });
  });

  it("asks for at least one leg and a valid quantity", () => {
    const result = buildConditionalBody({ clientRequestId: "r", symbol: "FPT", quantityText: "abc", exits: EMPTY_EXITS, info: STOCK_INFO });
    expect(result).toEqual({
      ok: false,
      errors: ["Khối lượng không hợp lệ.", "Nhập ít nhất một giá cắt lỗ hoặc chốt lời."],
    });
  });
});
