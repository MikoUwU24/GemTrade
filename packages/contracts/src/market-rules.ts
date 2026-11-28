import { z } from "zod";

const MAX_BPS = 10_000;

export const RULE_SCOPES = [
  "HOSE",
  "HNX",
  "UPCOM",
  "CW",
  "VN30F",
  "FEES",
  "MATCHING",
] as const;
export const ruleScopeSchema = z.enum(RULE_SCOPES);

const tickEntrySchema = z.object({
  minPrice: z.int().nonnegative(),
  tick: z.int().positive(),
});

export const tickTableSchema = z
  .array(tickEntrySchema)
  .min(1)
  .refine((entries) => entries[0]?.minPrice === 0, {
    message: "Tick table must start at minPrice 0",
  })
  .refine(
    (entries) =>
      entries.every((entry, index) => index === 0 || entry.minPrice > entries[index - 1]!.minPrice),
    {
      message: "Tick table minPrice entries must be strictly ascending",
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
    scope: z.literal("FEES"),
    effectiveFrom: effectiveFromSchema,
    params: feeRuleParamsSchema,
  }),
  z.object({
    scope: z.literal("MATCHING"),
    effectiveFrom: effectiveFromSchema,
    params: matchingRuleParamsSchema,
  }),
]);

export const marketRulesSeedSchema = z.array(ruleSetRecordSchema);

export type RuleScope = z.infer<typeof ruleScopeSchema>;
export type TickTable = z.infer<typeof tickTableSchema>;
export type ExchangeRuleParams = z.infer<typeof exchangeRuleParamsSchema>;
export type CwRuleParams = z.infer<typeof cwRuleParamsSchema>;
export type FeeRuleParams = z.infer<typeof feeRuleParamsSchema>;
export type MatchingRuleParams = z.infer<typeof matchingRuleParamsSchema>;
export type RuleSetRecord = z.infer<typeof ruleSetRecordSchema>;
