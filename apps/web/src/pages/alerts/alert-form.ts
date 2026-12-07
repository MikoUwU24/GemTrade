import {
  ALERT_COOLDOWN_DEFAULT_SEC,
  ALERT_COOLDOWN_MAX_SEC,
  ALERT_COOLDOWN_MIN_SEC,
  ALERT_NOTE_MAX_LENGTH,
  createAlertRequestSchema,
  INDICATOR_CATALOG,
  indicatorParamsSchema,
  type Alert,
  type AlertIssueCode,
  type AlertMode,
  type AlertOperator,
  type AlertStatus,
  type AlertTimeframe,
  type Clause,
  type Condition,
  type CreateAlertRequest,
  type IndicatorId,
  type IndicatorSpec,
  type Operand,
} from "@gemtrade/contracts";
import { ApiError } from "../../api/client";
import { messageForError } from "../../auth/error-messages";

const MULTI_OUTPUT_THRESHOLD = 1;
const MAX_FRACTION_DIGITS = 4;
const GROUPED_INTEGER = /^[1-9]\d{0,2}(?:\.\d{3})+$/;
const PLAIN_INTEGER = /^\d+$/;
const PLAIN_DECIMAL = /^(\d+)[.,](\d+)$/;

const VI_NUMBER_FORMATTER = new Intl.NumberFormat("vi-VN", {
  maximumFractionDigits: MAX_FRACTION_DIGITS,
});

const INDICATOR_BY_ID: ReadonlyMap<IndicatorId, IndicatorSpec> = new Map(
  INDICATOR_CATALOG.map((spec) => [spec.id, spec]),
);

export const TIMEFRAME_LABELS: Readonly<Record<AlertTimeframe, string>> = {
  "1m": "1 phút",
  "1D": "1 ngày",
};

export const MODE_LABELS: Readonly<Record<AlertMode, string>> = {
  once: "Một lần",
  every_bar: "Mỗi nến",
  once_per_day: "Mỗi ngày 1 lần",
};

export const STATUS_LABELS: Readonly<Record<AlertStatus, string>> = {
  active: "Đang hoạt động",
  paused: "Tạm dừng",
  fired: "Đã kích hoạt",
  expired: "Hết hạn",
  instrument_inactive: "Mã ngừng giao dịch",
};

export const OPERATOR_LABELS: Readonly<Record<AlertOperator, string>> = {
  ">": ">",
  "<": "<",
  ">=": ">=",
  "<=": "<=",
  crosses_above: "Cắt lên",
  crosses_below: "Cắt xuống",
};

const CONDITION_OPERATOR_TEXT: Readonly<Record<AlertOperator, string>> = {
  ">": ">",
  "<": "<",
  ">=": ">=",
  "<=": "<=",
  crosses_above: "cắt lên",
  crosses_below: "cắt xuống",
};

export type OperandKind = Operand["kind"];

export const OPERAND_KIND_LABELS: Readonly<Record<OperandKind, string>> = {
  price: "Giá",
  volume: "Khối lượng",
  changePct: "% Thay đổi",
  indicator: "Chỉ báo",
  const: "Hằng số",
};

const ALERT_ISSUE_MESSAGES: Readonly<Record<AlertIssueCode, string>> = {
  OUTPUT_UNKNOWN: "Đầu ra của chỉ báo không hợp lệ.",
  OUTPUT_REQUIRED: "Chỉ báo có nhiều đường, vui lòng chọn đầu ra cụ thể.",
  BOTH_CONST: "Không thể so sánh hai hằng số với nhau.",
  CROSS_NEEDS_SERIES:
    "Toán tử cắt lên/cắt xuống cần ít nhất một chuỗi giá trị (giá, khối lượng hoặc chỉ báo).",
  VOLUME_VS_PRICE: "Không thể so sánh trực tiếp khối lượng với giá hoặc chỉ báo theo giá.",
};

const FALLBACK_ISSUE_MESSAGE = "Điều kiện cảnh báo không hợp lệ.";

export interface OperandFormState {
  readonly kind: OperandKind;
  readonly constText: string;
  readonly indicatorId: IndicatorId;
  readonly indicatorParams: Readonly<Record<string, string>>;
  readonly indicatorOutput: string;
}

export interface ClauseFormState {
  readonly left: OperandFormState;
  readonly op: AlertOperator;
  readonly right: OperandFormState;
}

export interface AlertFormState {
  readonly symbol: string;
  readonly timeframe: AlertTimeframe;
  readonly mode: AlertMode;
  readonly cooldownText: string;
  readonly note: string;
  readonly clauses: readonly ClauseFormState[];
}

export type PayloadConversionResult =
  | { readonly ok: true; readonly payload: CreateAlertRequest }
  | { readonly ok: false; readonly errors: readonly string[] };

function parseUnsignedIntegerDigits(raw: string): string | null {
  if (PLAIN_INTEGER.test(raw)) return raw;
  if (GROUPED_INTEGER.test(raw)) return raw.replaceAll(".", "");
  return null;
}

/**
 * Parses a user-entered vi-VN number ("44.500" -> 44500, "1.300,5" -> 1300.5, "-2,5" -> -2.5).
 * Also accepts an English decimal dot ("1300.5") when it does not form 3-digit thousands groups.
 */
export function parseViNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1).trim() : trimmed;
  if (unsigned.length === 0) return null;

  const commaIndex = unsigned.indexOf(",");
  let numericText: string | null = null;
  if (commaIndex !== -1) {
    const whole = parseUnsignedIntegerDigits(unsigned.slice(0, commaIndex));
    const fraction = unsigned.slice(commaIndex + 1);
    if (whole !== null && PLAIN_INTEGER.test(fraction)) numericText = `${whole}.${fraction}`;
  } else {
    const whole = parseUnsignedIntegerDigits(unsigned);
    if (whole !== null) {
      numericText = whole;
    } else {
      const decimal = PLAIN_DECIMAL.exec(unsigned);
      if (decimal !== null) numericText = `${decimal[1]!}.${decimal[2]!}`;
    }
  }

  if (numericText === null) return null;
  const parsed = Number(negative ? `-${numericText}` : numericText);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatViNumber(value: number): string {
  return VI_NUMBER_FORMATTER.format(value);
}

export function getIndicatorSpec(id: IndicatorId): IndicatorSpec {
  return INDICATOR_BY_ID.get(id) ?? INDICATOR_CATALOG[0]!;
}

export function createIndicatorDefaults(
  id: IndicatorId,
): Pick<OperandFormState, "indicatorId" | "indicatorParams" | "indicatorOutput"> {
  const spec = getIndicatorSpec(id);
  const indicatorParams = Object.fromEntries(
    spec.params.map((parameter) => [parameter.name, formatViNumber(parameter.default)]),
  );
  const indicatorOutput =
    spec.outputs.length > MULTI_OUTPUT_THRESHOLD ? (spec.outputs[0] ?? "") : "";
  return { indicatorId: spec.id, indicatorParams, indicatorOutput };
}

function createDefaultOperand(kind: OperandKind): OperandFormState {
  return {
    kind,
    constText: "",
    ...createIndicatorDefaults("sma"),
  };
}

export function createDefaultClause(): ClauseFormState {
  return {
    left: createDefaultOperand("price"),
    op: ">=",
    right: createDefaultOperand("const"),
  };
}

export function createDefaultAlertForm(symbol = ""): AlertFormState {
  return {
    symbol: symbol.trim().toUpperCase(),
    timeframe: "1m",
    mode: "once",
    cooldownText: String(ALERT_COOLDOWN_DEFAULT_SEC),
    note: "",
    clauses: [createDefaultClause()],
  };
}

function operandToForm(operand: Operand): OperandFormState {
  const defaults = createIndicatorDefaults("sma");
  if (operand.kind === "const") {
    return { kind: "const", constText: formatViNumber(operand.value), ...defaults };
  }
  if (operand.kind === "indicator") {
    const spec = getIndicatorSpec(operand.params.id);
    const parameterRecord = operand.params as Record<string, unknown>;
    const indicatorParams = Object.fromEntries(
      spec.params.map((parameter) => {
        const value = parameterRecord[parameter.name];
        return [parameter.name, typeof value === "number" ? formatViNumber(value) : String(parameter.default)];
      }),
    );
    return {
      kind: "indicator",
      constText: "",
      indicatorId: operand.params.id,
      indicatorParams,
      indicatorOutput: operand.output ?? "",
    };
  }
  return { kind: operand.kind, constText: "", ...defaults };
}

export function fromAlertToForm(
  alert: Pick<Alert, "symbol" | "timeframe" | "condition" | "mode" | "cooldownSec"> & {
    readonly note?: string | null;
  },
): AlertFormState {
  return {
    symbol: alert.symbol,
    timeframe: alert.timeframe,
    mode: alert.mode,
    cooldownText: formatViNumber(alert.cooldownSec),
    note: alert.note ?? "",
    clauses: alert.condition.all.map((clause) => ({
      left: operandToForm(clause.left),
      op: clause.op,
      right: operandToForm(clause.right),
    })),
  };
}

function parseIndicatorOperand(
  state: OperandFormState,
  label: string,
  errors: string[],
): Operand | null {
  const spec = getIndicatorSpec(state.indicatorId);
  const rawParams: Record<string, unknown> = { id: spec.id };
  for (const parameter of spec.params) {
    const parsed = parseViNumber(state.indicatorParams[parameter.name] ?? "");
    if (parsed === null) {
      errors.push(`${label}: tham số ${parameter.name} của ${spec.label} không hợp lệ.`);
      return null;
    }
    rawParams[parameter.name] = parsed;
  }
  const checked = indicatorParamsSchema.safeParse(rawParams);
  if (!checked.success) {
    errors.push(`${label}: tham số chỉ báo ${spec.label} nằm ngoài phạm vi cho phép.`);
    return null;
  }
  const output =
    spec.outputs.length > MULTI_OUTPUT_THRESHOLD && state.indicatorOutput.trim().length > 0
      ? state.indicatorOutput.trim()
      : undefined;
  return output === undefined
    ? { kind: "indicator", params: checked.data }
    : { kind: "indicator", params: checked.data, output };
}

function parseOperand(state: OperandFormState, label: string, errors: string[]): Operand | null {
  if (state.kind === "price" || state.kind === "volume" || state.kind === "changePct") {
    return { kind: state.kind };
  }
  if (state.kind === "const") {
    const value = parseViNumber(state.constText);
    if (value === null) {
      errors.push(`${label}: vui lòng nhập giá trị số hợp lệ.`);
      return null;
    }
    return { kind: "const", value };
  }
  return parseIndicatorOperand(state, label, errors);
}

export function parseClauses(
  clauses: readonly ClauseFormState[],
  errors: string[],
  prefix = "Điều kiện",
): Clause[] {
  const parsed: Clause[] = [];
  for (const [index, clause] of clauses.entries()) {
    const clauseNumber = String(index + 1);
    const left = parseOperand(clause.left, `${prefix} ${clauseNumber} (vế trái)`, errors);
    const right = parseOperand(clause.right, `${prefix} ${clauseNumber} (vế phải)`, errors);
    if (left !== null && right !== null) {
      parsed.push({ left, op: clause.op, right });
    }
  }
  return parsed;
}

export function toCreateAlertPayload(form: AlertFormState): PayloadConversionResult {
  const errors: string[] = [];
  const symbol = form.symbol.trim().toUpperCase();
  if (symbol.length === 0) errors.push("Vui lòng nhập mã chứng khoán.");

  const cooldown = parseViNumber(form.cooldownText);
  if (
    cooldown === null ||
    !Number.isInteger(cooldown) ||
    cooldown < ALERT_COOLDOWN_MIN_SEC ||
    cooldown > ALERT_COOLDOWN_MAX_SEC
  ) {
    errors.push(
      `Thời gian chờ giữa hai lần báo phải từ ${formatViNumber(ALERT_COOLDOWN_MIN_SEC)} đến ${formatViNumber(ALERT_COOLDOWN_MAX_SEC)} giây.`,
    );
  }

  const trimmedNote = form.note.trim();
  if (trimmedNote.length > ALERT_NOTE_MAX_LENGTH) {
    errors.push(`Ghi chú tối đa ${String(ALERT_NOTE_MAX_LENGTH)} ký tự.`);
  }

  const clauses = parseClauses(form.clauses, errors);
  if (errors.length > 0) return { ok: false, errors };

  const candidate = {
    symbol,
    timeframe: form.timeframe,
    mode: form.mode,
    cooldownSec: cooldown,
    condition: { all: clauses },
    ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
  };
  const checked = createAlertRequestSchema.safeParse(candidate);
  if (!checked.success) return { ok: false, errors: [FALLBACK_ISSUE_MESSAGE] };
  return { ok: true, payload: checked.data };
}

function describeOperand(operand: Operand): string {
  switch (operand.kind) {
    case "price":
      return "Giá";
    case "volume":
      return "Khối lượng";
    case "changePct":
      return "% Thay đổi";
    case "const":
      return formatViNumber(operand.value);
    case "indicator": {
      const spec = getIndicatorSpec(operand.params.id);
      const record = operand.params as Record<string, unknown>;
      const args = spec.params
        .map((parameter) => {
          const value = record[parameter.name];
          return typeof value === "number" ? formatViNumber(value) : "";
        })
        .join(", ");
      const outputSuffix = operand.output ? `.${operand.output}` : "";
      return `${spec.label}(${args})${outputSuffix}`;
    }
  }
}

export function describeCondition(condition: Condition): string {
  return condition.all
    .map((clause) => {
      const left = describeOperand(clause.left);
      const op = CONDITION_OPERATOR_TEXT[clause.op];
      const right = describeOperand(clause.right);
      return `${left} ${op} ${right}`;
    })
    .join(" VÀ ");
}

export function messageForAlertIssue(issue: { readonly path: string; readonly code: string }): string {
  const mapped = ALERT_ISSUE_MESSAGES[issue.code as AlertIssueCode];
  return mapped ?? FALLBACK_ISSUE_MESSAGE;
}

export function messagesForAlertError(error: unknown): readonly string[] {
  if (
    error instanceof ApiError &&
    error.code === "ALERT_CONDITION_INVALID" &&
    error.issues !== undefined &&
    error.issues.length > 0
  ) {
    const unique = new Set(error.issues.map(messageForAlertIssue));
    return [...unique];
  }
  return [messageForError(error)];
}
