import { z } from "zod";

import { corporateActionSourceSchema } from "./market-rules.js";
import { SCREENER_COMPANY_TYPES } from "./screener.js";

export const PEER_MEDIAN_MIN = 5;
export const STATEMENT_PERIOD_LIMIT = { year: 5, quarter: 20 } as const;
const QUARTERS_PER_YEAR = 4;
const symbol = z.string().min(1);
const source = z.literal("Vietcap");
const figure = z.number().nullable();

const fiscalPeriod = z.object({
  fiscalYear: z.int().positive(),
  fiscalQuarter: z.int().positive().max(QUARTERS_PER_YEAR),
  publicDate: z.iso.date().nullable(),
});
const statementFields = {
  symbol, source,
  companyType: z.enum(SCREENER_COMPANY_TYPES),
  rows: z.array(z.object({ itemCode: z.string(), label: z.string(), values: z.array(z.int().nullable()) })),
};

export const statementsResponseSchema = z.discriminatedUnion("period", [
  z.object({
    ...statementFields,
    period: z.literal("year"),
    periods: z.array(fiscalPeriod.extend({ fiscalQuarter: z.literal(0) })).max(STATEMENT_PERIOD_LIMIT.year),
  }),
  z.object({
    ...statementFields,
    period: z.literal("quarter"),
    periods: z.array(fiscalPeriod).max(STATEMENT_PERIOD_LIMIT.quarter),
  }),
]).refine(({ periods, rows }) => rows.every((row) => row.values.length === periods.length), "Unaligned statement row");

const peerMetrics = z.object({
  pe: figure, pb: figure, roe: figure, revenueGrowthYoy: figure, profitGrowthYoy: figure,
});

export const peersResponseSchema = z.object({
  symbol, source,
  industry: z.string().nullable(),
  asOf: z.iso.date().nullable(),
  period: z.string(),
  peers: z.array(peerMetrics.extend({ symbol, self: z.boolean(), period: z.string() })),
  median: peerMetrics,
  medianReason: z.literal("fewer_than_5").nullable(),
  reason: z.literal("no_industry").nullable(),
});

export const shareholdersResponseSchema = z.object({
  symbol, source,
  items: z.array(z.object({
    ownerName: z.string(),
    ownerCode: z.string().nullable(),
    position: z.string().nullable(),
    quantity: z.int().nonnegative(),
    percentage: z.number().min(0).max(1),
    ownerType: z.string().nullable(),
    publicDate: z.iso.date(),
  })),
});

export const dividendsResponseSchema = z.object({
  symbol,
  items: z.array(z.object({
    kind: z.enum(["cash_dividend", "stock_dividend"]),
    exDate: z.iso.date(),
    recordDate: z.iso.date().nullable(),
    paymentDate: z.iso.date().nullable(),
    cashPerShare: z.int().positive().nullable(),
    ratioNumerator: z.int().positive().nullable(),
    ratioDenominator: z.int().positive().nullable(),
    source: corporateActionSourceSchema,
  })),
});

export type StatementsResponse = z.infer<typeof statementsResponseSchema>;
export type PeersResponse = z.infer<typeof peersResponseSchema>;
export type ShareholdersResponse = z.infer<typeof shareholdersResponseSchema>;
export type DividendsResponse = z.infer<typeof dividendsResponseSchema>;
