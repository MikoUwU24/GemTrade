import { z } from "zod";

import { walletCurrencySchema } from "./markets.js";
import { clientOrderIdSchema } from "./trading.js";

export const FX_SPREAD_BPS = 10;
export const FX_EXPIRY_MINUTES = 60;
export const FX_ORDER_STATUSES = ["pending", "filled", "cancelled", "expired"] as const;

export const fxOrderStatusSchema = z.enum(FX_ORDER_STATUSES).meta({ title: "FxOrderStatus" });

const positiveSafeInt = z.int().positive().max(Number.MAX_SAFE_INTEGER);

export const fxOrderCreateSchema = z
  .object({
    clientOrderId: clientOrderIdSchema,
    from: walletCurrencySchema,
    to: walletCurrencySchema,
    amount: positiveSafeInt,
  })
  .refine((order) => order.from !== order.to, {
    message: "Source and destination currencies must differ",
    path: ["to"],
  });

export const fxOrderSchema = z
  .object({
    id: z.uuid(),
    accountId: z.uuid(),
    clientOrderId: z.string(),
    from: walletCurrencySchema,
    to: walletCurrencySchema,
    amount: positiveSafeInt,
    amountTo: positiveSafeInt.nullable(),
    rate: z.string().regex(/^\d+(\.\d+)?$/).nullable(),
    status: fxOrderStatusSchema,
    placedAt: z.iso.datetime(),
    filledAt: z.iso.datetime().nullable(),
  })
  .meta({ title: "FxOrder" });

const fxRateStringSchema = z.string().regex(/^\d+(\.\d+)?$/);

export const fxOrderListResponseSchema = z
  .object({
    orders: z.array(fxOrderSchema),
  })
  .meta({ title: "FxOrderListResponse" });

export const fxRatesResponseSchema = z
  .object({
    rates: z.object({
      EURUSD: fxRateStringSchema.nullable(),
      GBPUSD: fxRateStringSchema.nullable(),
      USDJPY: fxRateStringSchema.nullable(),
    }),
    asOf: z.iso.datetime().nullable(),
  })
  .meta({ title: "FxRatesResponse" });

export type FxOrderStatus = z.infer<typeof fxOrderStatusSchema>;
export type FxOrderCreate = z.infer<typeof fxOrderCreateSchema>;
export type FxOrder = z.infer<typeof fxOrderSchema>;
export type FxOrderListResponse = z.infer<typeof fxOrderListResponseSchema>;
export type FxRatesResponse = z.infer<typeof fxRatesResponseSchema>;
