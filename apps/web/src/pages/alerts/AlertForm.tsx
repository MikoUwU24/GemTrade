import {
  ALERT_COOLDOWN_MAX_SEC,
  ALERT_COOLDOWN_MIN_SEC,
  ALERT_MAX_CLAUSES,
  ALERT_MODES,
  ALERT_NOTE_MAX_LENGTH,
  ALERT_OPERATORS,
  ALERT_TIMEFRAMES,
  alertSchema,
  INDICATOR_CATALOG,
  type Alert,
  type AlertMode,
  type AlertOperator,
  type AlertTimeframe,
  type IndicatorId,
} from "@gemtrade/contracts";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApi } from "../../api/context";
import {
  createDefaultAlertForm,
  createDefaultClause,
  createIndicatorDefaults,
  describeCondition,
  formatViNumber,
  getIndicatorSpec,
  messagesForAlertError,
  MODE_LABELS,
  OPERAND_KIND_LABELS,
  OPERATOR_LABELS,
  TIMEFRAME_LABELS,
  toCreateAlertPayload,
  type AlertFormState,
  type ClauseFormState,
  type OperandFormState,
  type OperandKind,
} from "./alert-form";

const ALERTS_PATH = "/alerts";
const MULTI_OUTPUT_THRESHOLD = 1;
const MIN_CLAUSE_COUNT = 1;
const SELECT_CLASS =
  "h-9 rounded-md border border-input bg-background px-2.5 text-sm shadow-xs focus-visible:border-ring focus-visible:outline-none";
const OPERAND_KINDS: readonly OperandKind[] = ["price", "volume", "changePct", "indicator", "const"];

interface IndicatorParameterInputProperties {
  readonly label: string;
  readonly name: string;
  readonly value: string;
  readonly onParameterChange: (name: string, value: string) => void;
}

function IndicatorParameterInput({ label, name, value, onParameterChange }: IndicatorParameterInputProperties) {
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onParameterChange(name, event.target.value),
    [name, onParameterChange],
  );
  return <Input aria-label={`${label} ${name}`} value={value} onChange={handleChange} className="w-16" />;
}

interface IndicatorFieldsProperties {
  readonly operand: OperandFormState;
  readonly spec: ReturnType<typeof getIndicatorSpec>;
  readonly onChange: (next: OperandFormState) => void;
}

function IndicatorFields({ operand, spec, onChange }: IndicatorFieldsProperties) {
  const handleIndicatorChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) =>
      onChange({ ...operand, ...createIndicatorDefaults(event.target.value as IndicatorId) }),
    [onChange, operand],
  );
  const handleParameterChange = useCallback(
    (name: string, value: string) =>
      onChange({ ...operand, indicatorParams: { ...operand.indicatorParams, [name]: value } }),
    [onChange, operand],
  );
  const handleOutputChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onChange({ ...operand, indicatorOutput: event.target.value }),
    [onChange, operand],
  );

  return (
    <>
      <select aria-label="Chỉ báo" value={operand.indicatorId} onChange={handleIndicatorChange} className={SELECT_CLASS}>
        {INDICATOR_CATALOG.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
      {spec.params.map((parameter) => (
        <IndicatorParameterInput
          key={parameter.name}
          label={spec.label}
          name={parameter.name}
          value={operand.indicatorParams[parameter.name] ?? ""}
          onParameterChange={handleParameterChange}
        />
      ))}
      {spec.outputs.length > MULTI_OUTPUT_THRESHOLD && (
        <select
          aria-label={`Đầu ra ${spec.label}`}
          value={operand.indicatorOutput}
          onChange={handleOutputChange}
          className={SELECT_CLASS}
        >
          {spec.outputs.map((output) => (
            <option key={output} value={output}>
              {output}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

interface OperandEditorProperties {
  readonly sideLabel: string;
  readonly operand: OperandFormState;
  readonly onChange: (next: OperandFormState) => void;
}

function OperandEditor({ sideLabel, operand, onChange }: OperandEditorProperties) {
  const spec = getIndicatorSpec(operand.indicatorId);
  const handleKindChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onChange({ ...operand, kind: event.target.value as OperandKind }),
    [onChange, operand],
  );
  const handleConstChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ ...operand, constText: event.target.value }),
    [onChange, operand],
  );

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label={`Loại ${sideLabel}`} value={operand.kind} onChange={handleKindChange} className={SELECT_CLASS}>
        {OPERAND_KINDS.map((kind) => (
          <option key={kind} value={kind}>
            {OPERAND_KIND_LABELS[kind]}
          </option>
        ))}
      </select>
      {operand.kind === "const" && (
        <Input
          aria-label={`Giá trị ${sideLabel}`}
          placeholder="VD: 44.500"
          value={operand.constText}
          onChange={handleConstChange}
          className="w-32"
        />
      )}
      {operand.kind === "indicator" && <IndicatorFields operand={operand} spec={spec} onChange={onChange} />}
    </div>
  );
}

interface ClauseRowProperties {
  readonly index: number;
  readonly clause: ClauseFormState;
  readonly canRemove: boolean;
  readonly labelPrefix?: string;
  readonly onUpdate: (index: number, next: ClauseFormState) => void;
  readonly onRemove: (index: number) => void;
}

export function ClauseRow({
  index,
  clause,
  canRemove,
  labelPrefix = "",
  onUpdate,
  onRemove,
}: ClauseRowProperties) {
  const clauseNumber = String(index + 1);
  const labelSuffix = labelPrefix.length > 0 ? `${labelPrefix} ${clauseNumber}` : clauseNumber;
  const handleLeft = useCallback((left: OperandFormState) => onUpdate(index, { ...clause, left }), [clause, index, onUpdate]);
  const handleOp = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onUpdate(index, { ...clause, op: event.target.value as AlertOperator }),
    [clause, index, onUpdate],
  );
  const handleRight = useCallback(
    (right: OperandFormState) => onUpdate(index, { ...clause, right }),
    [clause, index, onUpdate],
  );
  const handleRemove = useCallback(() => onRemove(index), [index, onRemove]);

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border p-2.5">
      <OperandEditor sideLabel={`vế trái ${labelSuffix}`} operand={clause.left} onChange={handleLeft} />
      <select aria-label={`Toán tử ${labelSuffix}`} value={clause.op} onChange={handleOp} className={SELECT_CLASS}>
        {ALERT_OPERATORS.map((op) => (
          <option key={op} value={op}>
            {OPERATOR_LABELS[op]}
          </option>
        ))}
      </select>
      <OperandEditor sideLabel={`vế phải ${labelSuffix}`} operand={clause.right} onChange={handleRight} />
      {canRemove && (
        <Button type="button" variant="ghost" size="sm" onClick={handleRemove} className="ml-auto">
          Xóa điều kiện
        </Button>
      )}
    </div>
  );
}

interface AlertBasicsFieldsProperties {
  readonly form: AlertFormState;
  readonly onChange: (patch: Partial<AlertFormState>) => void;
}

function AlertBasicsFields({ form, onChange }: AlertBasicsFieldsProperties) {
  const handleSymbol = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ symbol: event.target.value.toUpperCase() }),
    [onChange],
  );
  const handleTimeframe = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onChange({ timeframe: event.target.value as AlertTimeframe }),
    [onChange],
  );
  const handleMode = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onChange({ mode: event.target.value as AlertMode }),
    [onChange],
  );

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="space-y-1">
        <Label htmlFor="alert-symbol">Mã chứng khoán</Label>
        <Input id="alert-symbol" placeholder="VD: FPT" value={form.symbol} onChange={handleSymbol} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="alert-timeframe">Khung thời gian</Label>
        <select id="alert-timeframe" value={form.timeframe} onChange={handleTimeframe} className={`w-full ${SELECT_CLASS}`}>
          {ALERT_TIMEFRAMES.map((tf) => (
            <option key={tf} value={tf}>
              {TIMEFRAME_LABELS[tf]}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="alert-mode">Chế độ kích hoạt</Label>
        <select id="alert-mode" value={form.mode} onChange={handleMode} className={`w-full ${SELECT_CLASS}`}>
          {ALERT_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {MODE_LABELS[mode]}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

interface AlertExtrasFieldsProperties {
  readonly cooldownText: string;
  readonly note: string;
  readonly onChange: (patch: Partial<AlertFormState>) => void;
}

function AlertExtrasFields({ cooldownText, note, onChange }: AlertExtrasFieldsProperties) {
  const handleCooldown = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ cooldownText: event.target.value }),
    [onChange],
  );
  const handleNote = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ note: event.target.value }),
    [onChange],
  );

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <Label htmlFor="alert-cooldown">
          Thời gian chờ ({formatViNumber(ALERT_COOLDOWN_MIN_SEC)}–{formatViNumber(ALERT_COOLDOWN_MAX_SEC)} giây)
        </Label>
        <Input id="alert-cooldown" value={cooldownText} onChange={handleCooldown} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="alert-note">Ghi chú (tối đa {String(ALERT_NOTE_MAX_LENGTH)} ký tự)</Label>
        <Input id="alert-note" maxLength={ALERT_NOTE_MAX_LENGTH} value={note} onChange={handleNote} />
      </div>
    </div>
  );
}

function useClauseEditors(
  setErrors: (errors: readonly string[]) => void,
  setForm: React.Dispatch<React.SetStateAction<AlertFormState>>,
) {
  const updateClause = useCallback(
    (index: number, next: ClauseFormState) => {
      setErrors([]);
      setForm((previous) => ({
        ...previous,
        clauses: previous.clauses.map((item, itemIndex) => (itemIndex === index ? next : item)),
      }));
    },
    [setErrors, setForm],
  );
  const removeClause = useCallback(
    (index: number) => {
      setErrors([]);
      setForm((previous) => ({
        ...previous,
        clauses: previous.clauses.filter((_item, itemIndex) => itemIndex !== index),
      }));
    },
    [setErrors, setForm],
  );
  const addClause = useCallback(() => {
    setErrors([]);
    setForm((previous) => ({ ...previous, clauses: [...previous.clauses, createDefaultClause()] }));
  }, [setErrors, setForm]);
  return { updateClause, removeClause, addClause };
}

function useCreateAlertForm(initialSymbol: string, onCreated: (alert: Alert) => void) {
  const api = useApi();
  const [form, setForm] = useState<AlertFormState>(() => createDefaultAlertForm(initialSymbol));
  const [errors, setErrors] = useState<readonly string[]>([]);
  const clauseEditors = useClauseEditors(setErrors, setForm);

  useEffect(() => {
    const normalized = initialSymbol.trim().toUpperCase();
    if (normalized.length > 0) setForm((previous) => ({ ...previous, symbol: normalized }));
  }, [initialSymbol]);

  const createMutation = useMutation({
    mutationFn: async (body: unknown) => alertSchema.parse(await api.send("POST", ALERTS_PATH, { body })),
    onSuccess: (created) => {
      setErrors([]);
      setForm(createDefaultAlertForm(created.symbol));
      onCreated(created);
    },
    onError: (error) => setErrors(messagesForAlertError(error)),
  });

  const patchForm = useCallback((patch: Partial<AlertFormState>) => {
    setErrors([]);
    setForm((previous) => ({ ...previous, ...patch }));
  }, []);

  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const converted = toCreateAlertPayload(form);
      if (!converted.ok) {
        setErrors(converted.errors);
        return;
      }
      setErrors([]);
      createMutation.mutate(converted.payload);
    },
    [createMutation, form],
  );

  return { form, errors, isPending: createMutation.isPending, patchForm, ...clauseEditors, handleSubmit };
}

interface AlertFormProperties {
  readonly initialSymbol?: string;
  readonly onCreated: (alert: Alert) => void;
}

export function AlertForm({ initialSymbol = "", onCreated }: AlertFormProperties) {
  const { form, errors, isPending, patchForm, updateClause, removeClause, addClause, handleSubmit } =
    useCreateAlertForm(initialSymbol, onCreated);
  const preview = toCreateAlertPayload(form);

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4 rounded-md border bg-panel p-4">
      <h2 className="text-base font-semibold">Tạo cảnh báo mới</h2>
      <AlertBasicsFields form={form} onChange={patchForm} />
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">Điều kiện (tất cả đều đúng — VÀ)</span>
          {form.clauses.length < ALERT_MAX_CLAUSES && (
            <Button type="button" variant="outline" size="sm" onClick={addClause}>
              Thêm điều kiện
            </Button>
          )}
        </div>
        {form.clauses.map((clause, index) => (
          <ClauseRow
            key={index}
            index={index}
            clause={clause}
            canRemove={form.clauses.length > MIN_CLAUSE_COUNT}
            onUpdate={updateClause}
            onRemove={removeClause}
          />
        ))}
        {preview.ok && (
          <p className="text-xs text-muted-foreground">Tóm tắt: {describeCondition(preview.payload.condition)}</p>
        )}
      </div>
      <AlertExtrasFields cooldownText={form.cooldownText} note={form.note} onChange={patchForm} />
      {errors.length > 0 && (
        <div role="alert" className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive">
          {errors.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}
      <Button type="submit" disabled={isPending}>
        Tạo cảnh báo
      </Button>
    </form>
  );
}
