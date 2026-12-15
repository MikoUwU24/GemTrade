import { z } from "zod";

import { calendarEventKindSchema } from "./calendar.js";
import { conditionalKindSchema } from "./conditional-orders.js";
import { clientOrderIdSchema, orderSideSchema, orderStatusSchema, orderTypeSchema } from "./trading.js";

export const chartOverlaySchema = z.object({
  accountId: z.uuid(),
  position: z.object({ quantity: z.int(), avgPrice: z.int().nonnegative() }).nullable(),
  pendingOrders: z.array(z.object({
    id: z.uuid(), side: orderSideSchema, type: orderTypeSchema, limitPrice: z.int().positive().nullable(),
    remainingQuantity: z.int().positive(), status: orderStatusSchema, replaceable: z.boolean(),
  })),
  conditionalOrders: z.array(z.object({
    id: z.uuid(), side: orderSideSchema, kind: conditionalKindSchema, triggerPrice: z.int().positive(),
    limitPrice: z.int().positive().nullable(), quantity: z.int().positive(), ocoGroupId: z.uuid().nullable(),
  })),
  fills: z.array(z.object({
    barTs: z.iso.datetime(), side: orderSideSchema, quantity: z.int().positive(), avgPrice: z.int().positive(),
  })),
  events: z.array(z.object({ date: z.iso.date(), kind: calendarEventKindSchema, title: z.string() })),
  liquidationPrice: z.int().positive().nullable(),
});
export type ChartOverlay = z.infer<typeof chartOverlaySchema>;

export const orderReplaceBodySchema = z.object({ limitPrice: z.int().positive(), clientOrderId: clientOrderIdSchema });
export type OrderReplaceBody = z.infer<typeof orderReplaceBodySchema>;
export const conditionalReplaceBodySchema = z.object({ triggerPrice: z.int().positive(), limitPrice: z.int().positive().optional() });
export type ConditionalReplaceBody = z.infer<typeof conditionalReplaceBodySchema>;
