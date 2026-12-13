import { z } from "zod";

const MAX_BPS = 10_000;
const DEFAULT_MARGIN_WARN_BPS = 8_000;
const DEFAULT_MARGIN_LIQUIDATE_BPS = 9_000;

export const RULE_SCOPES = [
  "HOSE",
  "HNX",
  "UPCOM",
  "CW",
  "VN30F",
  "FEES",
  "MATCHING",
  "CORPORATE",
  "US",
  "US_FEES",
  "CORPORATE_US",
] as const;
export const ruleScopeSchema = z.enum(RULE_SCOPES);

export const CORPORATE_ACTION_SOURCES = ["dnse", "vnstock", "manual"] as const;
export const corporateActionSourceSchema = z.enum(CORPORATE_ACTION_SOURCES);
export const CORPORATE_ACTION_STATUSES = [
  "confirmed",
  "single_source",
  "conflict",
  "manual",
] as const;
export const corporateActionStatusSchema = z.enum(CORPORATE_ACTION_STATUSES);

const tickEntrySchema = z.object({
  minPrice: z.int().nonnegative(),
  tick: z.int().positive(),
});

export const ascendingTickTableSchema = z
  .array(tickEntrySchema)
  .min(1)
  .refine(
    (entries) =>
      entries.every((entry, index) => index === 0 || entry.minPrice > entries[index - 1]!.minPrice),
    {
      message: "Tick table minPrice entries must be strictly ascending",
    },
  );

export const tickTableSchema = ascendingTickTableSchema.refine(
  (entries) => entries[0]?.minPrice === 0,
  {
    message: "Tick table must start at minPrice 0",
  },
);

export const exchangeRuleParamsSchema = z.object({
  lotSize: z.int().positive(),
  bandBps: z.int().positive().max(MAX_BPS),
  settlementDays: z.int().positive(),
  tickSizes: z.object({
    stock: tickTableSchema,
    etf: tickTableSchema,
  }),
});

export const cwRuleParamsSchema = z.object({
  lotSize: z.int().positive(),
  settlementDays: z.int().positive(),
  tickSizes: tickTableSchema,
});

export const feeRuleParamsSchema = z.object({
  tradeFeeBps: z.int().positive().max(MAX_BPS),
  sellTaxBps: z.int().positive().max(MAX_BPS),
});

export const matchingRuleParamsSchema = z.object({
  volumeParticipationBps: z.int().positive().max(MAX_BPS),
  marketSlippageBps: z.int().positive().max(MAX_BPS),
});

export const futuresRuleParamsSchema = z
  .object({
    lotSize: z.int().positive(),
    tickSizes: tickTableSchema,
    bandBps: z.int().positive().max(MAX_BPS),
    initialMarginBps: z.int().positive().max(MAX_BPS),
    feePerContract: z.int().nonnegative(),
    taxBps: z.int().nonnegative().max(MAX_BPS),
    marginWarnBps: z.int().positive().max(MAX_BPS).default(DEFAULT_MARGIN_WARN_BPS),
    marginLiquidateBps: z.int().positive().max(MAX_BPS).default(DEFAULT_MARGIN_LIQUIDATE_BPS),
  })
  .refine((params) => params.marginWarnBps < params.marginLiquidateBps, {
    message: "marginWarnBps must be less than marginLiquidateBps",
  });

export const corporateRuleParamsSchema = z.object({
  cashPaymentFallbackDays: z.int().positive(),
  stockDividendLockDays: z.int().positive(),
  primarySource: z.literal("dnse"),
});

export const usRuleParamsSchema = z.object({
  lotSize: z.int().positive(),
  tickSizes: ascendingTickTableSchema,
  minTradablePrice: z.int().positive(),
  settlementDays: z.int().positive(),
  mktHoldBps: z.int().nonnegative().max(MAX_BPS),
  mktSlippageBps: z.int().nonnegative().max(MAX_BPS),
  maxBarVolumeBps: z.int().positive().max(MAX_BPS),
  iexVolumeFactor: z.int().positive(),
  initialCashUsdCents: z.int().nonnegative(),
});

export const usFeeRuleParamsSchema = z.object({
  buyFeeBps: z.int().nonnegative().max(MAX_BPS),
  sellFeeBps: z.int().nonnegative().max(MAX_BPS),
  secFeeSellPerMillion: z.int().nonnegative(),
});

export const corporateUsRuleParamsSchema = z.object({
  cashPaymentFallbackDays: z.int().positive(),
  primarySource: z.literal("yahoo"),
});

const effectiveFromSchema = z.iso.date();

export const ruleSetRecordSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("HOSE"),
    effectiveFrom: effectiveFromSchema,
    params: exchangeRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("HNX"),
    effectiveFrom: effectiveFromSchema,
    params: exchangeRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("UPCOM"),
    effectiveFrom: effectiveFromSchema,
    params: exchangeRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("CW"),
    effectiveFrom: effectiveFromSchema,
    params: cwRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("VN30F"),
    effectiveFrom: effectiveFromSchema,
    params: futuresRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("FEES"),
    effectiveFrom: effectiveFromSchema,
    params: feeRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("MATCHING"),
    effectiveFrom: effectiveFromSchema,
    params: matchingRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("CORPORATE"),
    effectiveFrom: effectiveFromSchema,
    params: corporateRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("US"),
    effectiveFrom: effectiveFromSchema,
    params: usRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("US_FEES"),
    effectiveFrom: effectiveFromSchema,
    params: usFeeRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("CORPORATE_US"),
    effectiveFrom: effectiveFromSchema,
    params: corporateUsRuleParamsSchema,
  }),
]);

export const marketRulesSeedSchema = z.array(ruleSetRecordSchema);

export type RuleScope = z.infer<typeof ruleScopeSchema>;
export type CorporateActionSource = z.infer<typeof corporateActionSourceSchema>;
export type CorporateActionStatus = z.infer<typeof corporateActionStatusSchema>;
export type TickTable = z.infer<typeof tickTableSchema>;
export type ExchangeRuleParams = z.infer<typeof exchangeRuleParamsSchema>;
export type CwRuleParams = z.infer<typeof cwRuleParamsSchema>;
export type FuturesRuleParams = z.infer<typeof futuresRuleParamsSchema>;
export type FeeRuleParams = z.infer<typeof feeRuleParamsSchema>;
export type MatchingRuleParams = z.infer<typeof matchingRuleParamsSchema>;
export type CorporateRuleParams = z.infer<typeof corporateRuleParamsSchema>;
export type UsRuleParams = z.infer<typeof usRuleParamsSchema>;
export type UsFeeRuleParams = z.infer<typeof usFeeRuleParamsSchema>;
export type CorporateUsRuleParams = z.infer<typeof corporateUsRuleParamsSchema>;
export type RuleSetRecord = z.infer<typeof ruleSetRecordSchema>;
