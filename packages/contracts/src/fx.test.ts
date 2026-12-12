import { describe, expect, it } from "vitest";

import {
  FX_EXPIRY_MINUTES,
  FX_SPREAD_BPS,
  fxOrderCreateSchema,
  fxOrderListResponseSchema,
  fxOrderSchema,
} from "./fx.js";

const SAMPLE_ID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a11";
const ACCOUNT_ID = "4a7d2e63-9b69-4b53-8d2f-3e5e1d2e0b22";
const EXPECTED_SPREAD_BPS = 10;
const EXPECTED_EXPIRY_MINUTES = 60;
const SAMPLE_AMOUNT = 10_000;
const SAMPLE_AMOUNT_TO = 9_215;
const EXPECTED_ORDER_COUNT = 2;

describe("fx contracts", () => {
  it("defines FX spread and expiry constants", () => {
    expect(FX_SPREAD_BPS).toBe(EXPECTED_SPREAD_BPS);
    expect(FX_EXPIRY_MINUTES).toBe(EXPECTED_EXPIRY_MINUTES);
  });

  it("validates fxOrderCreateSchema and rejects same currency or non-positive amount", () => {
    const valid = { clientOrderId: "fx-1", from: "USD" as const, to: "EUR" as const, amount: SAMPLE_AMOUNT };
    expect(fxOrderCreateSchema.parse(valid)).toEqual(valid);

    expect(fxOrderCreateSchema.safeParse({ ...valid, to: "USD" }).success).toBe(false);
    expect(fxOrderCreateSchema.safeParse({ ...valid, amount: 0 }).success).toBe(false);
    expect(fxOrderCreateSchema.safeParse({ ...valid, amount: -5 }).success).toBe(false);
    expect(fxOrderCreateSchema.safeParse({ ...valid, amount: 1.5 }).success).toBe(false);
    expect(fxOrderCreateSchema.safeParse({ ...valid, from: "VND" }).success).toBe(false);
    expect(fxOrderCreateSchema.safeParse({ ...valid, clientOrderId: "cond-1" }).success).toBe(false);
  });

  it("validates pending, filled, cancelled, and expired fxOrderSchema and list response", () => {
    const pending = {
      id: SAMPLE_ID,
      accountId: ACCOUNT_ID,
      clientOrderId: "fx-1",
      from: "USD" as const,
      to: "EUR" as const,
      amount: SAMPLE_AMOUNT,
      amountTo: null,
      rate: null,
      status: "pending" as const,
      placedAt: "2026-12-12T10:00:00.000Z",
      filledAt: null,
    };
    const filled = {
      ...pending,
      status: "filled" as const,
      amountTo: SAMPLE_AMOUNT_TO,
      rate: "0.9215",
      filledAt: "2026-12-12T10:15:00.000Z",
    };

    expect(fxOrderSchema.parse(pending)).toEqual(pending);
    expect(fxOrderSchema.parse(filled)).toEqual(filled);
    expect(fxOrderSchema.parse({ ...pending, status: "cancelled" }).status).toBe("cancelled");
    expect(fxOrderSchema.parse({ ...pending, status: "expired" }).status).toBe("expired");
    expect(fxOrderListResponseSchema.parse({ orders: [pending, filled] }).orders).toHaveLength(
      EXPECTED_ORDER_COUNT,
    );
    expect(fxOrderSchema.safeParse({ ...filled, rate: "not-a-rate" }).success).toBe(false);
  });
});
