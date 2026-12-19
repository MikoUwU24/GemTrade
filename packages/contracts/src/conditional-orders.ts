import { z } from "zod";

import {
  CLIENT_ORDER_ID_PATTERN,
  CONDITIONAL_ORDER_TYPES,
  conditionalLegSchema,
  conditionalOrderTypeSchema,
  MAX_ORDER_QUANTITY,
  normalizedSymbolSchema,
  orderExitsSchema,
  orderSideSchema,
  type ConditionalLeg,
  type ConditionalOrderType,
  type OrderExits,
} from "./trading.js";

export const CONDITIONAL_ORDERS_ACTIVE_MAX = 50;
export const CONDITIONAL_ORDER_TTL_SESSIONS = 30;

export const CONDITIONAL_KINDS = ["stop_loss", "take_profit"] as const;
export const CONDITIONAL_STATUSES = [
  "active",
  "triggered",
  "rejected",
  "cancelled",
  "expired",
] as const;
export const CONDITIONAL_CANCEL_REASONS = [
  "user",
  "oco_sibling",
  "parent_unfilled",
  "account_reset",
] as const;

export const conditionalKindSchema = z.enum(CONDITIONAL_KINDS);
export const conditionalStatusSchema = z.enum(CONDITIONAL_STATUSES);
export const conditionalCancelReasonSchema = z.enum(CONDITIONAL_CANCEL_REASONS);

export {
  CONDITIONAL_ORDER_TYPES,
  conditionalLegSchema,
  conditionalOrderTypeSchema,
  orderExitsSchema,
  type ConditionalLeg,
  type ConditionalOrderType,
  type OrderExits,
};

export const conditionalOrderCreateBodySchema = z
  .object({
    clientRequestId: z.string().regex(CLIENT_ORDER_ID_PATTERN),
    symbol: normalizedSymbolSchema,
    quantity: z.int().min(1).max(MAX_ORDER_QUANTITY),
    stopLoss: conditionalLegSchema.optional(),
    takeProfit: conditionalLegSchema.optional(),
  })
  .refine((body) => body.stopLoss !== undefined || body.takeProfit !== undefined, {
    message: "At least one of stopLoss or takeProfit must be provided",
    path: ["stopLoss"],
  });

export const conditionalOrderSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  symbol: z.string(),
  side: orderSideSchema,
  kind: conditionalKindSchema,
  triggerPrice: z.int().positive(),
  orderType: conditionalOrderTypeSchema,
  limitPrice: z.int().positive().nullable(),
  quantity: z.int().positive(),
  ocoGroupId: z.uuid().nullable(),
  parentOrderId: z.uuid().nullable(),
  status: conditionalStatusSchema,
  rejectCode: z.string().nullable(),
  rejectDetail: z.string().nullable(),
  cancelReason: conditionalCancelReasonSchema.nullable(),
  triggeredOrderId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  expiresOn: z.iso.date(),
});

export const conditionalOrdersResponseSchema = z.object({
  conditionalOrders: z.array(conditionalOrderSchema),
});

export type ConditionalKind = z.infer<typeof conditionalKindSchema>;
export type ConditionalStatus = z.infer<typeof conditionalStatusSchema>;
export type ConditionalCancelReason = z.infer<typeof conditionalCancelReasonSchema>;
export type ConditionalOrderCreateBody = z.infer<typeof conditionalOrderCreateBodySchema>;
export type ConditionalOrder = z.infer<typeof conditionalOrderSchema>;
export type ConditionalOrdersResponse = z.infer<typeof conditionalOrdersResponseSchema>;
