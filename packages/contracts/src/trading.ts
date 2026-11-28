import { z } from "zod";

export const ORDER_SIDES = ["buy", "sell"] as const;
export const ORDER_TYPES = ["LO", "MKT", "ATO", "ATC"] as const;
export const ORDER_STATUSES = [
  "open",
  "partially_filled",
  "filled",
  "cancelled",
  "expired",
] as const;
export const ACCOUNT_STATUSES = ["active", "frozen", "closed"] as const;
export const ACCOUNT_KINDS = ["base", "derivatives"] as const;

export const orderSideSchema = z.enum(ORDER_SIDES);
export const orderTypeSchema = z.enum(ORDER_TYPES);
export const orderStatusSchema = z.enum(ORDER_STATUSES);
export const accountStatusSchema = z.enum(ACCOUNT_STATUSES);
export const accountKindSchema = z.enum(ACCOUNT_KINDS);

export const BASE_INITIAL_CASH = 1_000_000_000;
export const DERIVATIVES_INITIAL_CASH = 500_000_000;
export const INITIAL_CASH_BY_KIND: Readonly<Record<AccountKind, number>> = {
  base: BASE_INITIAL_CASH,
  derivatives: DERIVATIVES_INITIAL_CASH,
};
export const CONTINUOUS_FUTURES_ALIASES = ["VN30F1M", "VN30F2M"] as const;
export function isContinuousFuturesAlias(symbol: string): boolean {
  return (CONTINUOUS_FUTURES_ALIASES as readonly string[]).includes(symbol);
}
export const CLIENT_ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_ORDER_QUANTITY = 1_000_000;
export const TRADE_ORDERS_CHANNEL = "trade:orders";
const SYMBOL_MAX_LENGTH = 20;

export const orderPlaceBodySchema = z
  .object({
    clientOrderId: z.string().regex(CLIENT_ORDER_ID_PATTERN),
    symbol: z
      .string()
      .trim()
      .min(1)
      .max(SYMBOL_MAX_LENGTH)
      .transform((value) => value.toUpperCase()),
    side: orderSideSchema,
    type: orderTypeSchema,
    quantity: z.int().min(1).max(MAX_ORDER_QUANTITY),
    limitPrice: z.int().positive().optional(),
  })
  .refine((body) => (body.type === "LO") === (body.limitPrice !== undefined), {
    message: "limitPrice is required for LO orders and forbidden for other order types",
    path: ["limitPrice"],
  });

export const orderSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  clientOrderId: z.string(),
  symbol: z.string(),
  side: orderSideSchema,
  type: orderTypeSchema,
  quantity: z.int().positive(),
  limitPrice: z.int().positive().nullable(),
  filledQuantity: z.int().nonnegative(),
  status: orderStatusSchema,
  placedAt: z.iso.datetime(),
  eligibleFrom: z.iso.datetime(),
  tradingDate: z.iso.date(),
});

export const fillSchema = z.object({
  barTs: z.iso.datetime(),
  quantity: z.int().positive(),
  price: z.int().positive(),
  fee: z.int().nonnegative(),
  tax: z.int().nonnegative(),
});

export const orderDetailSchema = orderSchema.extend({
  fills: z.array(fillSchema),
});

export const ordersQuerySchema = z.object({
  tradingDate: z.iso.date().optional(),
});

export const ordersResponseSchema = z.object({
  orders: z.array(orderSchema),
});

export const accountSummarySchema = z.object({
  id: z.uuid(),
  kind: accountKindSchema,
  status: accountStatusSchema,
});

export const accountsResponseSchema = z.object({
  accounts: z.array(accountSummarySchema),
});

export const positionSchema = z.object({
  symbol: z.string(),
  available: z.int().nonnegative(),
  held: z.int().nonnegative(),
  pending: z.int().nonnegative(),
  avgCost: z.int().nonnegative(),
});

export const accountDetailSchema = z.object({
  id: z.uuid(),
  kind: accountKindSchema,
  status: accountStatusSchema,
  initialCash: z.int().nonnegative(),
  cash: z.object({
    available: z.int().nonnegative(),
    held: z.int().nonnegative(),
  }),
  positions: z.array(positionSchema),
});

export const tradeOrderEventSchema = z.object({
  v: z.literal(1),
  orderId: z.uuid(),
});

export type OrderSide = z.infer<typeof orderSideSchema>;
export type OrderType = z.infer<typeof orderTypeSchema>;
export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type AccountStatus = z.infer<typeof accountStatusSchema>;
export type AccountKind = z.infer<typeof accountKindSchema>;
export type OrderPlaceBody = z.infer<typeof orderPlaceBodySchema>;
export type Order = z.infer<typeof orderSchema>;
export type Fill = z.infer<typeof fillSchema>;
export type OrderDetail = z.infer<typeof orderDetailSchema>;
export type OrdersQuery = z.infer<typeof ordersQuerySchema>;
export type OrdersResponse = z.infer<typeof ordersResponseSchema>;
export type AccountSummary = z.infer<typeof accountSummarySchema>;
export type AccountsResponse = z.infer<typeof accountsResponseSchema>;
export type Position = z.infer<typeof positionSchema>;
export type AccountDetail = z.infer<typeof accountDetailSchema>;
export type TradeOrderEvent = z.infer<typeof tradeOrderEventSchema>;
