import { indicatorParamsSchema, type IndicatorParams, type IndicatorSpec, type ParameterSpec } from "@gemtrade/contracts";
import { formatNumber } from "../../lib/format-number";

export type FieldErrors = Readonly<Record<string, string>>;

export type FormValidation =
  | { readonly success: true; readonly params: IndicatorParams }
  | { readonly success: false; readonly errors: FieldErrors };

// The only cross-field rule in the catalog is MACD fast < slow (a Zod refine → "custom" issue).
const CROSS_FIELD_MESSAGE = "Chu kỳ nhanh phải nhỏ hơn chu kỳ chậm";

function rangeMessage({ min, max, integer }: ParameterSpec): string {
  return `Nhập số ${integer ? "nguyên " : ""}từ ${formatNumber(min)} đến ${formatNumber(max)}`;
}

function toNumber(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim().replace(",", ".");
  return trimmed === "" ? Number.NaN : Number(trimmed);
}

export function validateIndicatorForm(spec: IndicatorSpec, values: Readonly<Record<string, string>>): FormValidation {
  const candidate = {
    id: spec.id,
    ...Object.fromEntries(spec.params.map((parameter) => [parameter.name, toNumber(values[parameter.name])])),
  };
  const parsed = indicatorParamsSchema.safeParse(candidate);
  if (parsed.success) return { success: true, params: parsed.data };

  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const field = String(issue.path[0]);
    const parameter = spec.params.find((candidateParameter) => candidateParameter.name === field);
    if (errors[field] !== undefined || parameter === undefined) continue;
    errors[field] = issue.code === "custom" ? CROSS_FIELD_MESSAGE : rangeMessage(parameter);
  }
  return { success: false, errors };
}
