import type { ScreenCondition, ScreenerFieldId, ScreenerFieldInfo } from "@gemtrade/contracts";
import { useCallback, type ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  defaultConditionForField,
  ENUM_VALUE_SUGGESTIONS,
  fieldLabel,
  OPERATOR_LABELS,
  operatorsForKind,
  parseViNumber,
  type ScreenOperator,
} from "./screener-fields";

const SELECT_CLASS =
  "h-9 rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus-visible:outline-none";

export interface ConditionRowProperties {
  readonly index: number;
  readonly condition: ScreenCondition;
  readonly fields: readonly ScreenerFieldInfo[];
  readonly onChange: (index: number, next: ScreenCondition) => void;
  readonly onRemove: (index: number) => void;
}

function switchOperator(condition: ScreenCondition, nextOperator: ScreenOperator): ScreenCondition {
  if (nextOperator === "between") {
    const base = "value" in condition && typeof condition.value === "number" ? condition.value : 0;
    return {
      field: condition.field as Extract<ScreenCondition, { op: "between" }>["field"],
      op: "between",
      min: base,
      max: base,
    };
  }
  if (nextOperator === "gt" || nextOperator === "gte" || nextOperator === "lt" || nextOperator === "lte") {
    const value =
      condition.op === "between"
        ? condition.min
        : "value" in condition && typeof condition.value === "number"
          ? condition.value
          : 0;
    return {
      field: condition.field as Extract<ScreenCondition, { op: "gt" }>["field"],
      op: nextOperator,
      value,
    };
  }
  return condition;
}

interface ValueInputsProperties {
  readonly index: number;
  readonly condition: ScreenCondition;
  readonly onChange: (index: number, next: ScreenCondition) => void;
}

function NumericValueInput({ index, condition, onChange }: ValueInputsProperties) {
  const displayIndex = index + 1;
  const handleNumericChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const parsed = parseViNumber(event.target.value);
      if (parsed === null || condition.op === "between" || condition.op === "in" || condition.op === "is") return;
      onChange(index, { ...condition, value: parsed });
    },
    [condition, index, onChange],
  );

  if (condition.op === "between" || condition.op === "in" || condition.op === "is") return null;
  return (
    <Input
      aria-label={`Giá trị điều kiện ${displayIndex}`}
      className="w-32"
      defaultValue={String(condition.value)}
      onChange={handleNumericChange}
    />
  );
}

function BetweenValueInputs({ index, condition, onChange }: ValueInputsProperties) {
  const displayIndex = index + 1;
  const handleMinChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const parsed = parseViNumber(event.target.value);
      if (parsed === null || condition.op !== "between") return;
      onChange(index, { ...condition, min: parsed, max: Math.max(parsed, condition.max) });
    },
    [condition, index, onChange],
  );
  const handleMaxChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const parsed = parseViNumber(event.target.value);
      if (parsed === null || condition.op !== "between") return;
      onChange(index, { ...condition, min: Math.min(condition.min, parsed), max: parsed });
    },
    [condition, index, onChange],
  );

  if (condition.op !== "between") return null;
  return (
    <div className="flex items-center gap-1.5">
      <Input
        aria-label={`Giá trị tối thiểu ${displayIndex}`}
        className="w-28"
        defaultValue={String(condition.min)}
        onChange={handleMinChange}
      />
      <span className="text-xs text-muted-foreground">đến</span>
      <Input
        aria-label={`Giá trị tối đa ${displayIndex}`}
        className="w-28"
        defaultValue={String(condition.max)}
        onChange={handleMaxChange}
      />
    </div>
  );
}

function EnumValueInput({ index, condition, onChange }: ValueInputsProperties) {
  const displayIndex = index + 1;
  const handleEnumChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (condition.op !== "in") return;
      const values = event.target.value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      if (values.length === 0) return;
      onChange(index, { ...condition, values });
    },
    [condition, index, onChange],
  );

  if (condition.op !== "in") return null;
  const suggestions = ENUM_VALUE_SUGGESTIONS[condition.field];
  return (
    <Input
      aria-label={`Danh sách giá trị ${displayIndex}`}
      className="w-48"
      placeholder={suggestions ? suggestions.join(", ") : "Nhập giá trị, cách bằng dấu phẩy"}
      defaultValue={condition.values.join(", ")}
      onChange={handleEnumChange}
    />
  );
}

function BooleanValueInput({ index, condition, onChange }: ValueInputsProperties) {
  const displayIndex = index + 1;
  const handleBooleanChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      if (condition.op !== "is") return;
      onChange(index, { ...condition, value: event.target.value === "true" });
    },
    [condition, index, onChange],
  );

  if (condition.op !== "is") return null;
  return (
    <select
      aria-label={`Giá trị đúng sai ${displayIndex}`}
      className={SELECT_CLASS}
      value={condition.value ? "true" : "false"}
      onChange={handleBooleanChange}
    >
      <option value="true">Có</option>
      <option value="false">Không</option>
    </select>
  );
}

function ConditionValueInputs({ index, condition, onChange }: ValueInputsProperties) {
  return (
    <>
      <NumericValueInput index={index} condition={condition} onChange={onChange} />
      <BetweenValueInputs index={index} condition={condition} onChange={onChange} />
      <EnumValueInput index={index} condition={condition} onChange={onChange} />
      <BooleanValueInput index={index} condition={condition} onChange={onChange} />
    </>
  );
}

export function ConditionRow({ index, condition, fields, onChange, onRemove }: ConditionRowProperties) {
  const displayIndex = index + 1;
  const currentField = fields.find((field) => field.id === condition.field);
  const allowedOperators = operatorsForKind(currentField?.kind ?? "numeric");

  const handleFieldChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const nextField = fields.find((field) => field.id === (event.target.value as ScreenerFieldId));
      if (nextField) onChange(index, defaultConditionForField(nextField));
    },
    [fields, index, onChange],
  );
  const handleOperatorChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onChange(index, switchOperator(condition, event.target.value as ScreenOperator)),
    [condition, index, onChange],
  );
  const handleRemove = useCallback(() => onRemove(index), [index, onRemove]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label={`Trường điều kiện ${displayIndex}`} className={SELECT_CLASS} value={condition.field} onChange={handleFieldChange}>
        {fields.map((field) => (
          <option key={field.id} value={field.id}>{fieldLabel(field.id)}</option>
        ))}
      </select>
      <select aria-label={`Toán tử điều kiện ${displayIndex}`} className={SELECT_CLASS} value={condition.op} onChange={handleOperatorChange}>
        {allowedOperators.map((operator) => (
          <option key={operator} value={operator}>{OPERATOR_LABELS[operator]}</option>
        ))}
      </select>
      <ConditionValueInputs index={index} condition={condition} onChange={onChange} />
      <Button type="button" variant="ghost" size="sm" onClick={handleRemove}>Xóa</Button>
    </div>
  );
}
