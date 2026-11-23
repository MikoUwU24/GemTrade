import type { IndicatorParams, IndicatorSpec, ParameterSpec } from "@gemtrade/contracts";
import { useCallback, useId, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { validateIndicatorForm, type FieldErrors } from "./validate-indicator-form";

const INTEGER_STEP = 1;
const DECIMAL_STEP = 0.1;

interface ParameterFieldProperties {
  readonly parameter: ParameterSpec;
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (name: string, value: string) => void;
}

function ParameterField({ parameter, value, error, onChange }: ParameterFieldProperties) {
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange(parameter.name, event.target.value),
    [onChange, parameter.name],
  );

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-xs font-medium">
        {parameter.name}
      </label>
      <Input
        id={inputId}
        type="number"
        inputMode="decimal"
        min={parameter.min}
        max={parameter.max}
        step={parameter.integer ? INTEGER_STEP : DECIMAL_STEP}
        value={value}
        onChange={handleChange}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : errorId}
      />
      {error !== undefined && (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

const initialValues = (spec: IndicatorSpec): Record<string, string> =>
  Object.fromEntries(spec.params.map((parameter) => [parameter.name, String(parameter.default)]));

interface IndicatorFormProperties {
  readonly spec: IndicatorSpec;
  readonly onSubmit: (params: IndicatorParams) => void;
  readonly onCancel: () => void;
}

export function IndicatorForm({ spec, onSubmit, onCancel }: IndicatorFormProperties) {
  const [values, setValues] = useState(() => initialValues(spec));
  const [errors, setErrors] = useState<FieldErrors>({});

  const handleFieldChange = useCallback(
    (name: string, value: string) => setValues((current) => ({ ...current, [name]: value })),
    [],
  );
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const result = validateIndicatorForm(spec, values);
      if (result.success) onSubmit(result.params);
      else setErrors(result.errors);
    },
    [spec, values, onSubmit],
  );

  return (
    <form onSubmit={handleSubmit} aria-label={`Tham số ${spec.label}`} className="flex flex-col gap-2 rounded-md border p-3" noValidate>
      <p className="text-sm font-semibold">{spec.label}</p>
      {spec.params.map((parameter) => (
        <ParameterField
          key={parameter.name}
          parameter={parameter}
          value={values[parameter.name] ?? ""}
          error={errors[parameter.name]}
          onChange={handleFieldChange}
        />
      ))}
      <div className="flex gap-2">
        <Button type="submit" size="sm">
          Thêm vào biểu đồ
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Huỷ
        </Button>
      </div>
    </form>
  );
}
