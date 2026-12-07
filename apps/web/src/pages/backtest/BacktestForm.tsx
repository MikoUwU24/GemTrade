import {
  BACKTEST_MAX_YEARS,
  BENCHMARK_SYMBOLS,
  type BacktestSpec,
  type BenchmarkSymbol,
  type Watchlist,
} from "@gemtrade/contracts";
import { useCallback, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ClauseRow } from "../alerts/AlertForm";
import { createDefaultClause, type ClauseFormState } from "../alerts/alert-form";
import {
  BACKTEST_MAX_ENTRY_CLAUSES,
  BACKTEST_MAX_EXIT_CLAUSES,
  BacktestFormValidationError,
  BENCHMARK_LABELS,
  buildBacktestSpec,
  createDefaultBacktestForm,
  UNIVERSE_KIND_LABELS,
  type BacktestFormValues,
  type UniverseKind,
} from "./backtest-form";
import type { ValidSavedScreen } from "./use-backtest";

const MIN_ENTRY_CLAUSES = 1;
const UNIVERSE_KINDS: readonly UniverseKind[] = ["symbol", "watchlist", "screen"];
const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm shadow-xs focus-visible:border-ring focus-visible:outline-none";

interface UniverseFieldsProperties {
  readonly form: BacktestFormValues;
  readonly watchlists: readonly Watchlist[];
  readonly validScreens: readonly ValidSavedScreen[];
  readonly onChange: (patch: Partial<BacktestFormValues>) => void;
}

function UniverseTargetField({ form, watchlists, validScreens, onChange }: UniverseFieldsProperties) {
  const handleSymbol = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ symbol: event.target.value.toUpperCase() }),
    [onChange],
  );
  const handleWatchlist = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onChange({ watchlistId: event.target.value }),
    [onChange],
  );
  const handleScreen = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onChange({ screenId: event.target.value }),
    [onChange],
  );

  if (form.universeKind === "symbol") {
    return (
      <div className="space-y-1">
        <Label htmlFor="backtest-symbol">Mã chứng khoán</Label>
        <Input id="backtest-symbol" placeholder="VD: FPT" value={form.symbol} onChange={handleSymbol} />
      </div>
    );
  }
  if (form.universeKind === "watchlist") {
    return (
      <div className="space-y-1">
        <Label htmlFor="backtest-watchlist">Danh sách theo dõi</Label>
        <select id="backtest-watchlist" value={form.watchlistId} onChange={handleWatchlist} className={SELECT_CLASS}>
          {watchlists.length === 0 && <option value="">Chưa có danh sách theo dõi</option>}
          {watchlists.map((list) => (
            <option key={list.id} value={list.id}>{list.name}</option>
          ))}
        </select>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Label htmlFor="backtest-screen">Bộ lọc đã lưu</Label>
      <select id="backtest-screen" value={form.screenId} onChange={handleScreen} className={SELECT_CLASS}>
        {validScreens.length === 0 && <option value="">Chưa có bộ lọc hợp lệ</option>}
        {validScreens.map((screen) => (
          <option key={screen.id} value={screen.id}>{screen.name}</option>
        ))}
      </select>
    </div>
  );
}

function UniverseFields(properties: UniverseFieldsProperties) {
  const { form, onChange } = properties;
  const handleKindChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) =>
      onChange({ universeKind: event.target.value as UniverseKind }),
    [onChange],
  );

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <Label htmlFor="backtest-universe-kind">Phạm vi mã</Label>
        <select id="backtest-universe-kind" value={form.universeKind} onChange={handleKindChange} className={SELECT_CLASS}>
          {UNIVERSE_KINDS.map((kind) => (
            <option key={kind} value={kind}>{UNIVERSE_KIND_LABELS[kind]}</option>
          ))}
        </select>
      </div>
      <UniverseTargetField {...properties} />
    </div>
  );
}

interface PeriodFieldsProperties {
  readonly from: string;
  readonly to: string;
  readonly onChange: (patch: Partial<BacktestFormValues>) => void;
}

function PeriodFields({ from, to, onChange }: PeriodFieldsProperties) {
  const handleFrom = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ from: event.target.value }),
    [onChange],
  );
  const handleTo = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ to: event.target.value }),
    [onChange],
  );

  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="backtest-from">Từ ngày</Label>
          <Input id="backtest-from" type="date" value={from} onChange={handleFrom} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="backtest-to">Đến ngày</Label>
          <Input id="backtest-to" type="date" value={to} onChange={handleTo} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Khung thời gian cố định: 1 ngày (1D) · Tối đa {String(BACKTEST_MAX_YEARS)} năm.
      </p>
    </div>
  );
}

interface ClausesSectionProperties {
  readonly title: string;
  readonly addLabel: string;
  readonly labelPrefix: string;
  readonly clauses: readonly ClauseFormState[];
  readonly maxClauses: number;
  readonly minClauses: number;
  readonly emptyMessage?: string;
  readonly onAdd: () => void;
  readonly onUpdate: (index: number, next: ClauseFormState) => void;
  readonly onRemove: (index: number) => void;
}

function ClausesSection({
  title,
  addLabel,
  labelPrefix,
  clauses,
  maxClauses,
  minClauses,
  emptyMessage,
  onAdd,
  onUpdate,
  onRemove,
}: ClausesSectionProperties) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{title}</span>
        <Button type="button" variant="outline" size="sm" disabled={clauses.length >= maxClauses} onClick={onAdd}>
          {addLabel}
        </Button>
      </div>
      {clauses.length === 0 && emptyMessage && (
        <p className="text-xs text-muted-foreground">{emptyMessage}</p>
      )}
      {clauses.map((clause, index) => (
        <ClauseRow
          key={index}
          index={index}
          clause={clause}
          canRemove={clauses.length > minClauses}
          labelPrefix={labelPrefix}
          onUpdate={onUpdate}
          onRemove={onRemove}
        />
      ))}
    </div>
  );
}

interface RiskFieldsProperties {
  readonly takeProfitPctText: string;
  readonly stopLossPctText: string;
  readonly maxHoldDaysText: string;
  readonly onChange: (patch: Partial<BacktestFormValues>) => void;
}

function RiskFields({ takeProfitPctText, stopLossPctText, maxHoldDaysText, onChange }: RiskFieldsProperties) {
  const handleTakeProfit = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ takeProfitPctText: event.target.value }),
    [onChange],
  );
  const handleStopLoss = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ stopLossPctText: event.target.value }),
    [onChange],
  );
  const handleMaxHold = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ maxHoldDaysText: event.target.value }),
    [onChange],
  );

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="space-y-1">
        <Label htmlFor="backtest-take-profit">Chốt lời (%)</Label>
        <Input id="backtest-take-profit" placeholder="VD: 15" value={takeProfitPctText} onChange={handleTakeProfit} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="backtest-stop-loss">Cắt lỗ (%)</Label>
        <Input id="backtest-stop-loss" placeholder="VD: 7" value={stopLossPctText} onChange={handleStopLoss} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="backtest-max-hold">Giữ tối đa (phiên)</Label>
        <Input id="backtest-max-hold" placeholder="VD: 20" value={maxHoldDaysText} onChange={handleMaxHold} />
      </div>
    </div>
  );
}

interface SizingFieldsProperties {
  readonly form: BacktestFormValues;
  readonly onChange: (patch: Partial<BacktestFormValues>) => void;
}

function SizingFields({ form, onChange }: SizingFieldsProperties) {
  const handlePositionPct = useCallback((event: ChangeEvent<HTMLInputElement>) => onChange({ positionPctNavText: event.target.value }), [onChange]);
  const handleMaxPositions = useCallback((event: ChangeEvent<HTMLInputElement>) => onChange({ maxPositionsText: event.target.value }), [onChange]);
  const handleInitialCash = useCallback((event: ChangeEvent<HTMLInputElement>) => onChange({ initialCashText: event.target.value }), [onChange]);
  const handleBenchmark = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onChange({ benchmark: event.target.value as BenchmarkSymbol }),
    [onChange],
  );

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="space-y-1">
        <Label htmlFor="backtest-position-pct">% NAV mỗi lệnh</Label>
        <Input id="backtest-position-pct" value={form.positionPctNavText} onChange={handlePositionPct} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="backtest-max-positions">Số vị thế tối đa</Label>
        <Input id="backtest-max-positions" value={form.maxPositionsText} onChange={handleMaxPositions} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="backtest-initial-cash">Vốn ban đầu (VND)</Label>
        <Input id="backtest-initial-cash" value={form.initialCashText} onChange={handleInitialCash} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="backtest-benchmark">Chỉ số so sánh</Label>
        <select id="backtest-benchmark" value={form.benchmark} onChange={handleBenchmark} className={SELECT_CLASS}>
          {BENCHMARK_SYMBOLS.map((symbol) => (
            <option key={symbol} value={symbol}>{BENCHMARK_LABELS[symbol]}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

interface ClauseListOptions {
  readonly field: "entry" | "exit";
  readonly maxClauses: number;
  readonly setForm: React.Dispatch<React.SetStateAction<BacktestFormValues>>;
  readonly clearErrors: () => void;
}

function useClauseListHandlers({ field, maxClauses, setForm, clearErrors }: ClauseListOptions) {
  const add = useCallback(() => {
    clearErrors();
    setForm((previous) => {
      if (previous[field].length >= maxClauses) return previous;
      return { ...previous, [field]: [...previous[field], createDefaultClause()] };
    });
  }, [clearErrors, field, maxClauses, setForm]);

  const update = useCallback(
    (index: number, next: ClauseFormState) => {
      clearErrors();
      setForm((previous) => ({
        ...previous,
        [field]: previous[field].map((item, itemIndex) => (itemIndex === index ? next : item)),
      }));
    },
    [clearErrors, field, setForm],
  );

  const remove = useCallback(
    (index: number) => {
      clearErrors();
      setForm((previous) => ({
        ...previous,
        [field]: previous[field].filter((_item, itemIndex) => itemIndex !== index),
      }));
    },
    [clearErrors, field, setForm],
  );

  return { add, update, remove };
}

interface BacktestFormControllerOptions {
  readonly watchlists: readonly Watchlist[];
  readonly validScreens: readonly ValidSavedScreen[];
  readonly submitError: string | null;
  readonly onClearSubmitError: () => void;
  readonly onSubmit: (spec: BacktestSpec) => void;
}

function useBacktestFormController(options: BacktestFormControllerOptions) {
  const { watchlists, validScreens, submitError, onClearSubmitError, onSubmit } = options;
  const [form, setForm] = useState<BacktestFormValues>(() => createDefaultBacktestForm());
  const [validationErrors, setValidationErrors] = useState<readonly string[]>([]);

  const effectiveForm = useMemo<BacktestFormValues>(
    () => ({
      ...form,
      watchlistId: form.watchlistId || watchlists[0]?.id || "",
      screenId: form.screenId || validScreens[0]?.id || "",
    }),
    [form, validScreens, watchlists],
  );

  const clearErrors = useCallback(() => {
    setValidationErrors([]);
    onClearSubmitError();
  }, [onClearSubmitError]);

  const patchForm = useCallback(
    (patch: Partial<BacktestFormValues>) => {
      clearErrors();
      setForm((previous) => ({ ...previous, ...patch }));
    },
    [clearErrors],
  );

  const entryHandlers = useClauseListHandlers({ field: "entry", maxClauses: BACKTEST_MAX_ENTRY_CLAUSES, setForm, clearErrors });
  const exitHandlers = useClauseListHandlers({ field: "exit", maxClauses: BACKTEST_MAX_EXIT_CLAUSES, setForm, clearErrors });

  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      try {
        const spec = buildBacktestSpec(effectiveForm);
        setValidationErrors([]);
        onSubmit(spec);
      } catch (error) {
        if (error instanceof BacktestFormValidationError) {
          setValidationErrors(error.errors);
          return;
        }
        throw error;
      }
    },
    [effectiveForm, onSubmit],
  );

  const displayedErrors =
    validationErrors.length > 0 ? validationErrors : submitError === null ? [] : [submitError];

  return { form: effectiveForm, displayedErrors, patchForm, entryHandlers, exitHandlers, handleSubmit };
}

interface BacktestFormProperties {
  readonly watchlists: readonly Watchlist[];
  readonly validScreens: readonly ValidSavedScreen[];
  readonly isPending: boolean;
  readonly submitError: string | null;
  readonly onClearSubmitError: () => void;
  readonly onSubmit: (spec: BacktestSpec) => void;
}

function FormErrorBanner({ errors }: { readonly errors: readonly string[] }) {
  if (errors.length === 0) return null;
  return (
    <div role="alert" className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive">
      {errors.map((message) => (
        <p key={message}>{message}</p>
      ))}
    </div>
  );
}

export function BacktestForm(properties: BacktestFormProperties) {
  const { watchlists, validScreens, isPending } = properties;
  const { form, displayedErrors, patchForm, entryHandlers, exitHandlers, handleSubmit } =
    useBacktestFormController(properties);

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4 rounded-md border bg-panel p-4">
      <h2 className="text-base font-semibold">Cấu hình backtest</h2>
      <UniverseFields form={form} watchlists={watchlists} validScreens={validScreens} onChange={patchForm} />
      <PeriodFields from={form.from} to={form.to} onChange={patchForm} />
      <ClausesSection
        title="Điều kiện mua (tất cả đều đúng — VÀ)"
        addLabel="Thêm điều kiện mua"
        labelPrefix="mua"
        clauses={form.entry}
        maxClauses={BACKTEST_MAX_ENTRY_CLAUSES}
        minClauses={MIN_ENTRY_CLAUSES}
        onAdd={entryHandlers.add}
        onUpdate={entryHandlers.update}
        onRemove={entryHandlers.remove}
      />
      <ClausesSection
        title="Điều kiện bán (bất kỳ điều kiện nào — HOẶC)"
        addLabel="Thêm điều kiện bán"
        labelPrefix="bán"
        clauses={form.exit}
        maxClauses={BACKTEST_MAX_EXIT_CLAUSES}
        minClauses={0}
        emptyMessage="Không bắt buộc. Bạn có thể chỉ dùng chốt lời, cắt lỗ hoặc số phiên giữ tối đa."
        onAdd={exitHandlers.add}
        onUpdate={exitHandlers.update}
        onRemove={exitHandlers.remove}
      />
      <RiskFields
        takeProfitPctText={form.takeProfitPctText}
        stopLossPctText={form.stopLossPctText}
        maxHoldDaysText={form.maxHoldDaysText}
        onChange={patchForm}
      />
      <SizingFields form={form} onChange={patchForm} />
      <FormErrorBanner errors={displayedErrors} />
      <Button type="submit" disabled={isPending}>{isPending ? "Đang gửi..." : "Chạy backtest"}</Button>
    </form>
  );
}
