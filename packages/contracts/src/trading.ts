import { z } from "zod";

import { ascendingTickTableSchema } from "./market-rules.js";
import { sessionPhaseSchema } from "./market-data.js";
import { walletBalanceSchema } from "./international.js";
import { internationalMarketSchema, marketSchema, marketStatusValueSchema, SYMBOL_MAX_LENGTH, walletCurrencySchema } from "./markets.js";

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
export const ACCOUNT_KINDS = ["base", "derivatives", "international"] as const;
export const ACCOUNT_PURPOSES = ["personal", "competition"] as const;
export const INSTRUMENT_KINDS = ["stock", "etf", "cw", "future", "index"] as const;
export const INSTRUMENT_STATUSES = ["listed", "suspended", "delisted", "expired"] as const;

export const orderSideSchema = z.enum(ORDER_SIDES);
export const orderTypeSchema = z.enum(ORDER_TYPES);
export const orderStatusSchema = z.enum(ORDER_STATUSES);
export const accountStatusSchema = z.enum(ACCOUNT_STATUSES);
export const accountKindSchema = z.enum(ACCOUNT_KINDS);
export const accountPurposeSchema = z.enum(ACCOUNT_PURPOSES);
export const instrumentKindSchema = z.enum(INSTRUMENT_KINDS);
export const instrumentStatusSchema = z.enum(INSTRUMENT_STATUSES);

export const BASE_INITIAL_CASH = 1_000_000_000;
export const DERIVATIVES_INITIAL_CASH = 500_000_000;
export const INTERNATIONAL_INITIAL_CASH = 10_000_000;
export const ACCOUNT_RESET_COOLDOWN_DAYS = 7;
export const INITIAL_CASH_BY_KIND: Readonly<Record<AccountKind, number>> = {
  base: BASE_INITIAL_CASH,
  derivatives: DERIVATIVES_INITIAL_CASH,
  international: INTERNATIONAL_INITIAL_CASH,
};
export const CONTINUOUS_FUTURES_ALIASES = ["VN30F1M", "VN30F2M"] as const;
export function isContinuousFuturesAlias(symbol: string): boolean {
  return (CONTINUOUS_FUTURES_ALIASES as readonly string[]).includes(symbol);
}
export const CLIENT_ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Orders placed by a triggered conditional use `cond-<conditionalId>`; users may not take that namespace. */
export const CONDITIONAL_CLIENT_ORDER_PREFIX = "cond-";
export const clientOrderIdSchema = z.string().regex(CLIENT_ORDER_ID_PATTERN)
  .refine((clientOrderId) => !clientOrderId.startsWith(CONDITIONAL_CLIENT_ORDER_PREFIX), {
    message: `clientOrderId must not start with "${CONDITIONAL_CLIENT_ORDER_PREFIX}" (reserved for conditional orders); choose another id`,
  });
export const MAX_ORDER_QUANTITY = 1_000_000;
export const TRADE_ORDERS_CHANNEL = "trade:orders";

export const CONDITIONAL_ORDER_TYPES = ["LO", "MKT"] as const;
export const conditionalOrderTypeSchema = z.enum(CONDITIONAL_ORDER_TYPES);

export const normalizedSymbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(SYMBOL_MAX_LENGTH)
  .transform((value) => value.toUpperCase());

export const conditionalLegSchema = z
  .object({
    triggerPrice: z.int().positive(),
    orderType: conditionalOrderTypeSchema,
    limitPrice: z.int().positive().optional(),
  })
  .refine((leg) => (leg.orderType === "LO") === (leg.limitPrice !== undefined), {
    message: "limitPrice is required for LO legs and forbidden for MKT legs",
    path: ["limitPrice"],
  });

export const orderExitsSchema = z.object({
  stopLoss: conditionalLegSchema.optional(),
  takeProfit: conditionalLegSchema.optional(),
});

export const orderPlaceBodySchema = z
  .object({
    clientOrderId: clientOrderIdSchema,
    symbol: normalizedSymbolSchema,
    side: orderSideSchema,
    type: orderTypeSchema,
    quantity: z.int().min(1).max(MAX_ORDER_QUANTITY),
    limitPrice: z.int().positive().optional(),
    exits: orderExitsSchema.optional(),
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
  requestedSymbol: z.string(),
  side: orderSideSchema,
  type: orderTypeSchema,
  quantity: z.int().positive(),
  limitPrice: z.int().positive().nullable(),
  filledQuantity: z.int().nonnegative(),
  status: orderStatusSchema,
  placedAt: z.iso.datetime(),
  eligibleFrom: z.iso.datetime(),
  /** Ids of the conditional exits created with this buy (`exits` on POST /orders); absent otherwise. */
  exitConditionalOrderIds: z.array(z.uuid()).optional(),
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
  purpose: accountPurposeSchema,
  seasonId: z.uuid().nullable(),
  status: accountStatusSchema,
  periodNo: z.int().min(1),
  initialCash: z.int().nonnegative(),
  createdAt: z.iso.datetime(),
  closedAt: z.iso.datetime().nullable(),
  resetAvailableAt: z.iso.datetime().nullable(),
});

export const accountsResponseSchema = z.object({
  accounts: z.array(accountSummarySchema),
});

export const accountResetResponseSchema = z.object({
  account: accountSummarySchema,
});

export const pendingLotSchema = z.object({
  quantity: z.int().positive(),
  availableOn: z.iso.date(),
});

export const positionSchema = z.object({
  symbol: z.string(),
  kind: instrumentKindSchema,
  instrumentStatus: instrumentStatusSchema,
  available: z.int().nonnegative(),
  held: z.int().nonnegative(),
  pending: z.int().nonnegative(),
  pendingLots: z.array(pendingLotSchema),
  avgCost: z.int().nonnegative(),
  lastClose: z.int().positive().nullable(),
  lastTradingDate: z.iso.date().nullable(),
});

export const baseAccountDetailSchema = z.object({
  kind: z.literal("base"),
  id: z.uuid(),
  status: accountStatusSchema,
  periodNo: z.int().min(1),
  initialCash: z.int().nonnegative(),
  cash: z.object({
    available: z.int().nonnegative(),
    held: z.int().nonnegative(),
  }),
  positions: z.array(positionSchema),
});

export const futuresPositionSchema = z.object({
  symbol: z.string(),
  netQuantity: z.int(),
  avgPrice: z.int().nonnegative(),
  lastSettlePrice: z.int().positive().nullable(),
  markPrice: z.int().positive().nullable(),
  unrealizedPnl: z.int(),
});

export const marginSchema = z.object({
  netAsset: z.int(),
  unrealizedPnl: z.int(),
  marginInUse: z.int().nonnegative(),
  marginAvailable: z.int(),
});

export const derivativesAccountDetailSchema = z.object({
  kind: z.literal("derivatives"),
  id: z.uuid(),
  status: accountStatusSchema,
  periodNo: z.int().min(1),
  initialCash: z.int().nonnegative(),
  cash: z.object({
    balance: z.int(),
  }),
  margin: marginSchema,
  positions: z.array(futuresPositionSchema),
});

export const internationalAccountDetailSchema = z.object({
  kind: z.literal("international"),
  id: z.uuid(),
  status: accountStatusSchema,
  periodNo: z.int().min(1),
  initialCash: z.int().nonnegative(),
  wallets: z.array(walletBalanceSchema),
  /** Null on a competition account, which is valued in its season's currency instead (BR-199). */
  navUsdCents: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  season: z
    .object({
      market: internationalMarketSchema,
      currency: walletCurrencySchema,
      navMinor: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    })
    .optional(),
  positions: z.array(positionSchema),
  /** US status, kept for S15 clients; `marketStatuses` carries every market (BR-176). */
  marketStatus: marketStatusValueSchema,
  marketStatuses: z.object({
    us: marketStatusValueSchema,
    xetra: marketStatusValueSchema,
    lse: marketStatusValueSchema,
    paris: marketStatusValueSchema,
    tse: marketStatusValueSchema,
  }),
});

export const accountDetailSchema = z.discriminatedUnion("kind", [
  baseAccountDetailSchema,
  derivativesAccountDetailSchema,
  internationalAccountDetailSchema,
]);

export const tradingInfoSchema = z.object({
  symbol: z.string(),
  contractSymbol: z.string(),
  kind: instrumentKindSchema,
  exchange: z.string(),
  status: instrumentStatusSchema,
  priceScale: z.int().nonnegative(),
  tradingDate: z.iso.date(),
  phase: sessionPhaseSchema,
  tradable: z.boolean(),
  lastTradingDate: z.iso.date().nullable(),
  lotSize: z.int().positive(),
  tickSizes: ascendingTickTableSchema,
  limits: z
    .object({
      ref: z.int().positive(),
      ceil: z.int().positive(),
      floor: z.int().positive(),
    })
    .nullable(),
  fees: z
    .object({
      tradeFeeBps: z.int().nonnegative(),
      sellTaxBps: z.int().nonnegative(),
    })
    .nullable(),
  futures: z
    .object({
      vndPerPriceUnit: z.int().positive(),
      initialMarginBps: z.int().positive(),
      feePerContract: z.int().nonnegative(),
      taxBps: z.int().nonnegative(),
    })
    .nullable(),
  us: z
    .object({
      minTradablePrice: z.int().positive(),
      mktHoldBps: z.int().nonnegative(),
      secFeeSellPerMillion: z.int().nonnegative(),
      refPrice: z.int().positive().nullable(),
    })
    .nullable()
    .optional(),
  /** XETRA, LSE, Euronext Paris and TSE (S16); `band` only on TSE (D9). */
  international: z
    .object({
      market: marketSchema.exclude(["vn", "us"]),
      currency: walletCurrencySchema,
      priceDivisor: z.int().positive(),
      buyFeeBps: z.int().nonnegative(),
      sellFeeBps: z.int().nonnegative(),
      buyTaxBps: z.int().nonnegative(),
      mktHoldBps: z.int().nonnegative(),
      refPrice: z.int().positive().nullable(),
      band: z.object({ ceiling: z.int().positive(), floor: z.int().positive() }).nullable(),
    })
    .nullable()
    .optional(),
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
export type AccountPurpose = z.infer<typeof accountPurposeSchema>;
export type InstrumentKind = z.infer<typeof instrumentKindSchema>;
export type InstrumentStatus = z.infer<typeof instrumentStatusSchema>;
export type OrderPlaceBody = z.infer<typeof orderPlaceBodySchema>;
export type ConditionalOrderType = z.infer<typeof conditionalOrderTypeSchema>;
export type ConditionalLeg = z.infer<typeof conditionalLegSchema>;
export type OrderExits = z.infer<typeof orderExitsSchema>;
export type Order = z.infer<typeof orderSchema>;
export type Fill = z.infer<typeof fillSchema>;
export type OrderDetail = z.infer<typeof orderDetailSchema>;
export type OrdersQuery = z.infer<typeof ordersQuerySchema>;
export type OrdersResponse = z.infer<typeof ordersResponseSchema>;
export type AccountSummary = z.infer<typeof accountSummarySchema>;
export type AccountsResponse = z.infer<typeof accountsResponseSchema>;
export type AccountReset = z.infer<typeof accountResetResponseSchema>;
export type PendingLotDto = z.infer<typeof pendingLotSchema>;
export type Position = z.infer<typeof positionSchema>;
export type BaseAccountDetail = z.infer<typeof baseAccountDetailSchema>;
export type FuturesPosition = z.infer<typeof futuresPositionSchema>;
export type Margin = z.infer<typeof marginSchema>;
export type DerivativesAccountDetail = z.infer<typeof derivativesAccountDetailSchema>;
export type InternationalAccountDetail = z.infer<typeof internationalAccountDetailSchema>;
export type AccountDetail = z.infer<typeof accountDetailSchema>;
export type TradingInfo = z.infer<typeof tradingInfoSchema>;
export type TradeOrderEvent = z.infer<typeof tradeOrderEventSchema>;
