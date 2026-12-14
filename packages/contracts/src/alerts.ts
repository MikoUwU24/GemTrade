import { z } from "zod";

import {
  INDICATOR_CATALOG,
  indicatorParamsSchema,
  type IndicatorId,
  type IndicatorSpec,
} from "./indicators.js";
import { SYMBOL_MAX_LENGTH } from "./markets.js";

export const ALERT_OPERATORS = [">", "<", ">=", "<=", "crosses_above", "crosses_below"] as const;
export const ALERT_TIMEFRAMES = ["1m", "1D"] as const;
export const ALERT_MODES = ["once", "every_bar", "once_per_day"] as const;
export const ALERT_STATUSES = [
  "active",
  "paused",
  "fired",
  "expired",
  "instrument_inactive",
] as const;
export const ALERT_UPDATE_STATUSES = ["active", "paused"] as const;
export const ALERT_ISSUE_CODES = [
  "OUTPUT_UNKNOWN",
  "OUTPUT_REQUIRED",
  "BOTH_CONST",
  "CROSS_NEEDS_SERIES",
  "VOLUME_VS_PRICE",
] as const;

export const ALERT_COOLDOWN_DEFAULT_SEC = 300;
export const ALERT_COOLDOWN_MIN_SEC = 300;
export const ALERT_COOLDOWN_MAX_SEC = 86_400;
export const ALERT_NOTE_MAX_LENGTH = 200;
export const ALERT_MAX_CLAUSES = 3;

const SINGLE_CLAUSE_COUNT = 1;
const MULTI_OUTPUT_THRESHOLD = 1;

export const alertOperatorSchema = z.enum(ALERT_OPERATORS).meta({ title: "AlertOperator" });
export const alertTimeframeSchema = z.enum(ALERT_TIMEFRAMES).meta({ title: "AlertTimeframe" });
export const alertModeSchema = z.enum(ALERT_MODES).meta({ title: "AlertMode" });

// Valkey pub/sub: the API (CRUD) and housekeeping publish, the processor applies.
export const ALERTS_CHANGED_CHANNEL = "alerts:changed";
export const ALERT_CHANGE_OPS = ["upsert", "delete"] as const;
export const alertChangeOpSchema = z.enum(ALERT_CHANGE_OPS).meta({ title: "AlertChangeOp" });
export const alertChangeEventSchema = z
  .object({ id: z.uuid(), op: alertChangeOpSchema })
  .meta({ title: "AlertChangeEvent" });
export type AlertChangeEvent = z.infer<typeof alertChangeEventSchema>;
export const alertStatusSchema = z.enum(ALERT_STATUSES).meta({ title: "AlertStatus" });

export const priceOperandSchema = z
  .strictObject({ kind: z.literal("price") })
  .meta({ title: "PriceOperand" });
export const volumeOperandSchema = z
  .strictObject({ kind: z.literal("volume") })
  .meta({ title: "VolumeOperand" });
export const changePctOperandSchema = z
  .strictObject({ kind: z.literal("changePct") })
  .meta({ title: "ChangePctOperand" });
export const indicatorOperandSchema = z
  .strictObject({
    kind: z.literal("indicator"),
    params: indicatorParamsSchema,
    output: z.string().min(1).optional(),
  })
  .meta({ title: "IndicatorOperand" });
export const constOperandSchema = z
  .strictObject({
    kind: z.literal("const"),
    value: z.number().finite(),
  })
  .meta({ title: "ConstOperand" });

export const operandSchema = z
  .discriminatedUnion("kind", [
    priceOperandSchema,
    volumeOperandSchema,
    changePctOperandSchema,
    indicatorOperandSchema,
    constOperandSchema,
  ])
  .meta({ title: "Operand" });

export const clauseSchema = z
  .strictObject({
    left: operandSchema,
    op: alertOperatorSchema,
    right: operandSchema,
  })
  .meta({ title: "Clause" });

export const conditionSchema = z
  .strictObject({
    all: z.array(clauseSchema).min(1).max(ALERT_MAX_CLAUSES),
  })
  .meta({ title: "Condition" });

export const createAlertRequestSchema = z.object({
  symbol: z.string().trim().min(1).max(SYMBOL_MAX_LENGTH).toUpperCase(),
  timeframe: alertTimeframeSchema,
  condition: conditionSchema,
  mode: alertModeSchema,
  cooldownSec: z
    .int()
    .min(ALERT_COOLDOWN_MIN_SEC)
    .max(ALERT_COOLDOWN_MAX_SEC)
    .default(ALERT_COOLDOWN_DEFAULT_SEC),
  note: z.string().trim().max(ALERT_NOTE_MAX_LENGTH).optional(),
});

export const updateAlertRequestSchema = z.object({
  status: z.enum(ALERT_UPDATE_STATUSES),
});

export const alertSchema = z.object({
  id: z.uuid(),
  symbol: z.string(),
  timeframe: alertTimeframeSchema,
  condition: conditionSchema,
  mode: alertModeSchema,
  cooldownSec: z.int().min(ALERT_COOLDOWN_MIN_SEC).max(ALERT_COOLDOWN_MAX_SEC),
  tickPrice: z.boolean(),
  status: alertStatusSchema,
  note: z.string().nullable(),
  expiresAt: z.iso.datetime(),
  lastFiredAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

export const alertListSchema = z.object({
  alerts: z.array(alertSchema),
});

export type AlertOperator = z.infer<typeof alertOperatorSchema>;
export type AlertTimeframe = z.infer<typeof alertTimeframeSchema>;
export type AlertMode = z.infer<typeof alertModeSchema>;
export type AlertStatus = z.infer<typeof alertStatusSchema>;
export type AlertIssueCode = (typeof ALERT_ISSUE_CODES)[number];
export type Operand = z.infer<typeof operandSchema>;
export type Clause = z.infer<typeof clauseSchema>;
export type Condition = z.infer<typeof conditionSchema>;
export type CreateAlertRequest = z.infer<typeof createAlertRequestSchema>;
export type UpdateAlertRequest = z.infer<typeof updateAlertRequestSchema>;
export type Alert = z.infer<typeof alertSchema>;
export type AlertList = z.infer<typeof alertListSchema>;

export interface AlertIssue {
  readonly path: string;
  readonly code: AlertIssueCode;
}

const INDICATOR_SPEC_BY_ID: ReadonlyMap<IndicatorId, IndicatorSpec> = new Map(
  INDICATOR_CATALOG.map((spec) => [spec.id, spec]),
);
const CROSS_OPERATORS: ReadonlySet<AlertOperator> = new Set(["crosses_above", "crosses_below"]);
const PRICE_SCALE_INDICATORS: ReadonlySet<IndicatorId> = new Set(["sma", "ema", "bollinger"]);
const VOLUME_SCALE_INDICATORS: ReadonlySet<IndicatorId> = new Set(["volumeMa"]);

const isVolumeScale = (operand: Operand): boolean =>
  operand.kind === "volume" ||
  (operand.kind === "indicator" && VOLUME_SCALE_INDICATORS.has(operand.params.id));

const isPriceScale = (operand: Operand): boolean =>
  operand.kind === "price" ||
  (operand.kind === "indicator" && PRICE_SCALE_INDICATORS.has(operand.params.id));

const validateOperand = (operand: Operand, path: string): readonly AlertIssue[] => {
  if (operand.kind !== "indicator") {
    return [];
  }
  const spec = INDICATOR_SPEC_BY_ID.get(operand.params.id);
  if (spec === undefined) {
    return [];
  }
  if (operand.output === undefined) {
    return spec.outputs.length > MULTI_OUTPUT_THRESHOLD
      ? [{ path: `${path}.output`, code: "OUTPUT_REQUIRED" }]
      : [];
  }
  return spec.outputs.includes(operand.output)
    ? []
    : [{ path: `${path}.output`, code: "OUTPUT_UNKNOWN" }];
};

const validateClause = (clause: Clause, index: number): readonly AlertIssue[] => {
  const path = `all.${String(index)}`;
  const issues: AlertIssue[] = [
    ...validateOperand(clause.left, `${path}.left`),
    ...validateOperand(clause.right, `${path}.right`),
  ];

  const bothConst = clause.left.kind === "const" && clause.right.kind === "const";
  if (bothConst) {
    issues.push({ path, code: "BOTH_CONST" });
    if (CROSS_OPERATORS.has(clause.op)) {
      issues.push({ path, code: "CROSS_NEEDS_SERIES" });
    }
  }

  const volumeVsPrice =
    (isVolumeScale(clause.left) && isPriceScale(clause.right)) ||
    (isPriceScale(clause.left) && isVolumeScale(clause.right));
  if (volumeVsPrice) {
    issues.push({ path, code: "VOLUME_VS_PRICE" });
  }

  return issues;
};

export const validateCondition = (condition: Condition): readonly AlertIssue[] =>
  condition.all.flatMap((clause, index) => validateClause(clause, index));

export const isTickPriceCondition = ({
  timeframe,
  condition,
}: {
  readonly timeframe: AlertTimeframe;
  readonly condition: Condition;
}): boolean => {
  if (timeframe !== "1m" || condition.all.length !== SINGLE_CLAUSE_COUNT) {
    return false;
  }
  const [clause] = condition.all;
  return (
    clause !== undefined &&
    clause.left.kind === "price" &&
    (clause.op === ">=" || clause.op === "<=") &&
    clause.right.kind === "const"
  );
};
