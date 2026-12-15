import { describe, expect, it } from "vitest";

import {
  CONDITIONAL_CANCEL_REASONS,
  CONDITIONAL_KINDS,
  CONDITIONAL_ORDER_TTL_SESSIONS,
  CONDITIONAL_ORDERS_ACTIVE_MAX,
  CONDITIONAL_STATUSES,
  conditionalLegSchema,
  conditionalOrderCreateBodySchema,
  conditionalOrderSchema,
  conditionalOrdersResponseSchema,
  orderExitsSchema,
} from "./conditional-orders.js";
import { problemCodeSchema } from "./market.js";
import { orderPlaceBodySchema } from "./trading.js";

const SAMPLE_UUID_1 = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a11";
const SAMPLE_UUID_2 = "7b2e9a14-1c3d-4e5f-8a9b-0c1d2e3f4a55";
const SAMPLE_UUID_3 = "9a1b2c3d-4e5f-4a6b-8c7d-1e2f3a4b5c6d";
const EXPECTED_ACTIVE_MAX = 50;
const EXPECTED_TTL_SESSIONS = 30;
const SL_TRIGGER_PRICE = 43000;
const TP_LIMIT_PRICE = 49900;

describe("conditional order constants", () => {
  it("exposes expected limits, TTL, kinds, statuses, and cancel reasons", () => {
    expect(CONDITIONAL_ORDERS_ACTIVE_MAX).toBe(EXPECTED_ACTIVE_MAX);
    expect(CONDITIONAL_ORDER_TTL_SESSIONS).toBe(EXPECTED_TTL_SESSIONS);
    expect(CONDITIONAL_KINDS).toEqual(["stop_loss", "take_profit"]);
    expect(CONDITIONAL_STATUSES).toEqual([
      "active",
      "triggered",
      "rejected",
      "cancelled",
      "expired",
    ]);
    expect(CONDITIONAL_CANCEL_REASONS).toEqual([
      "user",
      "oco_sibling",
      "parent_unfilled",
      "account_reset",
    ]);
  });
});

describe("conditionalLegSchema", () => {
  it("accepts LO leg with limitPrice and MKT leg without limitPrice", () => {
    expect(
      conditionalLegSchema.safeParse({
        triggerPrice: 44000,
        orderType: "LO",
        limitPrice: 43900,
      }).success,
    ).toBe(true);
    expect(
      conditionalLegSchema.safeParse({
        triggerPrice: 44000,
        orderType: "MKT",
      }).success,
    ).toBe(true);
  });

  it("rejects an LO leg without limitPrice", () => {
    const result = conditionalLegSchema.safeParse({
      triggerPrice: 44000,
      orderType: "LO",
    });
    expect(result.success).toBe(false);
  });

  it("rejects an MKT leg with limitPrice", () => {
    const result = conditionalLegSchema.safeParse({
      triggerPrice: 44000,
      orderType: "MKT",
      limitPrice: 43900,
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-positive or non-integer triggerPrice", () => {
    expect(conditionalLegSchema.safeParse({ triggerPrice: 0, orderType: "MKT" }).success).toBe(
      false,
    );
    expect(conditionalLegSchema.safeParse({ triggerPrice: -100, orderType: "MKT" }).success).toBe(
      false,
    );
    expect(
      conditionalLegSchema.safeParse({ triggerPrice: 44.5, orderType: "MKT" }).success,
    ).toBe(false);
  });
});

describe("conditionalOrderCreateBodySchema", () => {
  it("rejects a body without any leg", () => {
    const result = conditionalOrderCreateBodySchema.safeParse({
      clientRequestId: "c1",
      symbol: "fpt",
      quantity: 100,
    });
    expect(result.success).toBe(false);
  });

  it("accepts a body with both legs and normalizes symbol", () => {
    const result = conditionalOrderCreateBodySchema.parse({
      clientRequestId: "c1",
      symbol: "  fpt ",
      quantity: 100,
      stopLoss: { triggerPrice: 44000, orderType: "MKT" },
      takeProfit: { triggerPrice: 52000, orderType: "LO", limitPrice: 51900 },
    });
    expect(result.symbol).toBe("FPT");
    expect(result.stopLoss).toEqual({ triggerPrice: 44000, orderType: "MKT" });
    expect(result.takeProfit).toEqual({ triggerPrice: 52000, orderType: "LO", limitPrice: 51900 });
  });

  it("accepts a body with only stopLoss or only takeProfit", () => {
    expect(
      conditionalOrderCreateBodySchema.safeParse({
        clientRequestId: "c-sl",
        symbol: "VNM",
        quantity: 100,
        stopLoss: { triggerPrice: 60000, orderType: "MKT" },
      }).success,
    ).toBe(true);
    expect(
      conditionalOrderCreateBodySchema.safeParse({
        clientRequestId: "c-tp",
        symbol: "VNM",
        quantity: 100,
        takeProfit: { triggerPrice: 70000, orderType: "LO", limitPrice: 69900 },
      }).success,
    ).toBe(true);
  });

  it("enforces CLIENT_ORDER_ID_PATTERN on clientRequestId", () => {
    expect(
      conditionalOrderCreateBodySchema.safeParse({
        clientRequestId: "bad id",
        symbol: "FPT",
        quantity: 100,
        stopLoss: { triggerPrice: 44000, orderType: "MKT" },
      }).success,
    ).toBe(false);
  });
});

describe("orderExitsSchema and orderPlaceBodySchema.exits", () => {
  it("orderPlaceBodySchema accepts exits and still rejects an LO without limitPrice", () => {
    const parsed = orderPlaceBodySchema.parse({
      clientOrderId: "c-exit-1",
      symbol: "fpt",
      side: "buy",
      type: "LO",
      quantity: 100,
      limitPrice: 45000,
      exits: orderExitsSchema.parse({
        stopLoss: { triggerPrice: SL_TRIGGER_PRICE, orderType: "MKT" },
        takeProfit: { triggerPrice: 50000, orderType: "LO", limitPrice: TP_LIMIT_PRICE },
      }),
    });
    expect(parsed.exits?.stopLoss?.triggerPrice).toBe(SL_TRIGGER_PRICE);
    expect(parsed.exits?.takeProfit?.limitPrice).toBe(TP_LIMIT_PRICE);

    expect(
      orderPlaceBodySchema.safeParse({
        clientOrderId: "c-exit-2",
        symbol: "fpt",
        side: "buy",
        type: "LO",
        quantity: 100,
        exits: {
          stopLoss: { triggerPrice: 43000, orderType: "MKT" },
        },
      }).success,
    ).toBe(false);
  });
});

describe("conditionalOrderSchema and conditionalOrdersResponseSchema", () => {
  const validConditionalOrder = {
    id: SAMPLE_UUID_1,
    accountId: SAMPLE_UUID_2,
    symbol: "FPT",
    side: "sell" as const,
    kind: "stop_loss" as const,
    triggerPrice: 44000,
    orderType: "MKT" as const,
    limitPrice: null,
    quantity: 100,
    ocoGroupId: SAMPLE_UUID_3,
    parentOrderId: null,
    status: "active" as const,
    rejectCode: null,
    rejectDetail: null,
    cancelReason: null,
    triggeredOrderId: null,
    createdAt: "2030-01-07T02:30:00.000Z",
    expiresOn: "2030-02-20",
  };

  it("parses valid active and rejected conditional order DTOs", () => {
    const active = validConditionalOrder;
    const rejected = {
      ...active,
      kind: "take_profit" as const,
      orderType: "LO" as const,
      limitPrice: 52000,
      status: "rejected" as const,
      rejectCode: "CONDITIONAL_POSITION_INSUFFICIENT",
      rejectDetail: "Available position is insufficient",
    };

    expect(conditionalOrderSchema.parse(active)).toEqual(active);
    expect(
      conditionalOrdersResponseSchema.parse({ conditionalOrders: [active, rejected] }),
    ).toEqual({ conditionalOrders: [active, rejected] });
  });

  it("a conditional order carries its side, and CONDITIONAL_POSITION_CLOSED is a problem code", () => {
    const parsed = conditionalOrderSchema.parse({ ...validConditionalOrder, side: "buy" });
    expect(parsed.side).toBe("buy");
    expect(() => conditionalOrderSchema.parse({ ...validConditionalOrder, side: "hold" })).toThrow();
    expect(problemCodeSchema.parse("CONDITIONAL_POSITION_CLOSED")).toBe(
      "CONDITIONAL_POSITION_CLOSED",
    );
  });
});

describe("conditional order problem codes", () => {
  it("includes all 6 S11 conditional problem codes", () => {
    expect(problemCodeSchema.options).toEqual(
      expect.arrayContaining([
        "CONDITIONAL_LIMIT_REACHED",
        "CONDITIONAL_ACCOUNT_KIND",
        "CONDITIONAL_POSITION_INSUFFICIENT",
        "CONDITIONAL_OCO_ORDER",
        "CONDITIONAL_NOT_ACTIVE",
        "CONDITIONAL_TICK_SIZE",
      ]),
    );
  });
});
