import {
  BACKTEST_MAX_SYMBOLS,
  BACKTEST_MAX_YEARS,
  backtestSpecSchema,
  type BacktestSpec,
  type BacktestStatus,
  type BacktestUniverse,
  type BenchmarkSymbol,
} from "@gemtrade/contracts";
import { messageForError } from "../../auth/error-messages";
import {
  createDefaultClause,
  formatViNumber,
  parseClauses,
  parseViNumber,
  type ClauseFormState,
} from "../alerts/alert-form";

export const BACKTEST_MAX_ENTRY_CLAUSES = 3;
export const BACKTEST_MAX_EXIT_CLAUSES = 3;

const PERCENT_SCALE = 100;
const MAX_TAKE_PROFIT_PERCENT = 1000;
const MAX_STOP_LOSS_PERCENT = 100;
const MAX_POSITION_NAV_PERCENT = 100;
const MAX_HOLD_DAYS = 2500;
const DEFAULT_POSITION_NAV_TEXT = "10";
const DEFAULT_MAX_POSITIONS_TEXT = "10";
const DEFAULT_INITIAL_CASH = 1_000_000_000;
const DEFAULT_LOOKBACK_YEARS = 1;
const DATE_PARTS_COUNT = 3;
const TWR_DECIMALS = 2;
const NULL_DISPLAY = "—";
const VN_TIME_ZONE = "Asia/Ho_Chi_Minh";

const VN_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: VN_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export type UniverseKind = BacktestUniverse["kind"];

export const UNIVERSE_KIND_LABELS: Readonly<Record<UniverseKind, string>> = {
  symbol: "Một mã",
  watchlist: "Danh sách theo dõi",
  screen: "Bộ lọc đã lưu",
};

export const BENCHMARK_LABELS: Readonly<Record<BenchmarkSymbol, string>> = {
  VNINDEX: "VNINDEX",
  VN30: "VN30",
  HNXINDEX: "HNX",
};

export const BACKTEST_STATUS_LABELS: Readonly<Record<BacktestStatus, string>> = {
  queued: "Đang chờ chạy",
  running: "Đang chạy",
  done: "Hoàn thành",
  failed: "Thất bại",
};

export interface BacktestFormValues {
  readonly universeKind: UniverseKind;
  readonly symbol: string;
  readonly watchlistId: string;
  readonly screenId: string;
  readonly from: string;
  readonly to: string;
  readonly entry: readonly ClauseFormState[];
  readonly exit: readonly ClauseFormState[];
  readonly takeProfitPctText: string;
  readonly stopLossPctText: string;
  readonly maxHoldDaysText: string;
  readonly positionPctNavText: string;
  readonly maxPositionsText: string;
  readonly initialCashText: string;
  readonly benchmark: BenchmarkSymbol;
}

export class BacktestFormValidationError extends Error {
  readonly errors: readonly string[];

  constructor(errors: readonly string[]) {
    super(errors.join(" "));
    this.name = "BacktestFormValidationError";
    this.errors = errors;
  }
}

interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function parseIsoDate(isoDate: string): CalendarDate | null {
  const parts = isoDate.trim().split("-");
  if (parts.length !== DATE_PARTS_COUNT) return null;
  const [yearPart, monthPart, dayPart] = parts;
  const year = Number(yearPart);
  const month = Number(monthPart);
  const day = Number(dayPart);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

function addCalendarYearsUtcMs(date: CalendarDate, years: number): number {
  const targetYear = date.year + years;
  const daysInMonth = new Date(Date.UTC(targetYear, date.month, 0)).getUTCDate();
  const clampedDay = Math.min(date.day, daysInMonth);
  return Date.UTC(targetYear, date.month - 1, clampedDay);
}

function shiftIsoDateYears(isoDate: string, deltaYears: number): string {
  const parsed = parseIsoDate(isoDate);
  if (parsed === null) return isoDate;
  const shiftedMs = addCalendarYearsUtcMs(parsed, deltaYears);
  return new Date(shiftedMs).toISOString().slice(0, "YYYY-MM-DD".length);
}

export function createDefaultBacktestForm(now: Date = new Date()): BacktestFormValues {
  const to = VN_DATE_FORMATTER.format(now);
  const from = shiftIsoDateYears(to, -DEFAULT_LOOKBACK_YEARS);
  return {
    universeKind: "symbol",
    symbol: "",
    watchlistId: "",
    screenId: "",
    from,
    to,
    entry: [createDefaultClause()],
    exit: [],
    takeProfitPctText: "",
    stopLossPctText: "",
    maxHoldDaysText: "",
    positionPctNavText: DEFAULT_POSITION_NAV_TEXT,
    maxPositionsText: DEFAULT_MAX_POSITIONS_TEXT,
    initialCashText: formatViNumber(DEFAULT_INITIAL_CASH),
    benchmark: "VNINDEX",
  };
}

function parseUniverse(form: BacktestFormValues, errors: string[]): BacktestUniverse | null {
  if (form.universeKind === "symbol") {
    const symbol = form.symbol.trim().toUpperCase();
    if (symbol.length === 0) {
      errors.push("Vui lòng nhập mã chứng khoán.");
      return null;
    }
    return { kind: "symbol", symbol };
  }
  if (form.universeKind === "watchlist") {
    if (form.watchlistId.trim().length === 0) {
      errors.push("Vui lòng chọn danh sách theo dõi.");
      return null;
    }
    return { kind: "watchlist", watchlistId: form.watchlistId.trim() };
  }
  if (form.screenId.trim().length === 0) {
    errors.push("Vui lòng chọn bộ lọc đã lưu.");
    return null;
  }
  return { kind: "screen", screenId: form.screenId.trim() };
}

function validateDateRange(from: string, to: string, errors: string[]): void {
  const fromDate = parseIsoDate(from);
  const toDate = parseIsoDate(to);
  if (fromDate === null || toDate === null) {
    errors.push("Vui lòng chọn ngày bắt đầu và ngày kết thúc hợp lệ.");
    return;
  }
  const fromMs = Date.UTC(fromDate.year, fromDate.month - 1, fromDate.day);
  const toMs = Date.UTC(toDate.year, toDate.month - 1, toDate.day);
  if (fromMs >= toMs) {
    errors.push("Ngày kết thúc phải sau ngày bắt đầu.");
    return;
  }
  const maxToMs = addCalendarYearsUtcMs(fromDate, BACKTEST_MAX_YEARS);
  if (toMs > maxToMs) {
    errors.push(`Khoảng thời gian backtest không được vượt quá ${String(BACKTEST_MAX_YEARS)} năm.`);
  }
}

interface OptionalPercentRange {
  readonly label: string;
  readonly maxPercent: number;
}

function parseOptionalPercent(
  raw: string,
  range: OptionalPercentRange,
  errors: string[],
): number | undefined {
  if (raw.trim().length === 0) return undefined;
  const parsed = parseViNumber(raw);
  if (parsed === null || parsed <= 0 || parsed > range.maxPercent) {
    errors.push(`${range.label} phải lớn hơn 0% và tối đa ${formatViNumber(range.maxPercent)}%.`);
    return undefined;
  }
  return parsed / PERCENT_SCALE;
}

function parseOptionalMaxHoldDays(raw: string, errors: string[]): number | undefined {
  if (raw.trim().length === 0) return undefined;
  const parsed = parseViNumber(raw);
  if (parsed === null || !Number.isInteger(parsed) || parsed < 1 || parsed > MAX_HOLD_DAYS) {
    errors.push(`Số phiên giữ tối đa phải là số nguyên từ 1 đến ${formatViNumber(MAX_HOLD_DAYS)}.`);
    return undefined;
  }
  return parsed;
}

function parseSizingFields(form: BacktestFormValues, errors: string[]) {
  const positionPct = parseViNumber(form.positionPctNavText);
  if (positionPct === null || positionPct <= 0 || positionPct > MAX_POSITION_NAV_PERCENT) {
    errors.push(`Tỷ trọng mỗi lệnh phải lớn hơn 0% và tối đa ${String(MAX_POSITION_NAV_PERCENT)}%.`);
  }

  const maxPositions = parseViNumber(form.maxPositionsText);
  if (
    maxPositions === null ||
    !Number.isInteger(maxPositions) ||
    maxPositions < 1 ||
    maxPositions > BACKTEST_MAX_SYMBOLS
  ) {
    errors.push(`Số vị thế tối đa phải là số nguyên từ 1 đến ${String(BACKTEST_MAX_SYMBOLS)}.`);
  }

  const initialCash = parseViNumber(form.initialCashText);
  if (initialCash === null || initialCash <= 0) {
    errors.push("Vốn ban đầu phải lớn hơn 0.");
  }

  return {
    positionPctNav: positionPct === null ? 0 : positionPct / PERCENT_SCALE,
    maxPositions: maxPositions ?? 0,
    initialCash: initialCash ?? 0,
  };
}

/**
 * Converts user-entered vi-VN form values into a schema-validated `BacktestSpec`.
 * Throws `BacktestFormValidationError` with Vietnamese error messages if invalid.
 */
export function buildBacktestSpec(form: BacktestFormValues): BacktestSpec {
  const errors: string[] = [];
  const universe = parseUniverse(form, errors);
  validateDateRange(form.from, form.to, errors);

  if (form.entry.length < 1 || form.entry.length > BACKTEST_MAX_ENTRY_CLAUSES) {
    errors.push(`Cần từ 1 đến ${String(BACKTEST_MAX_ENTRY_CLAUSES)} điều kiện mua.`);
  }
  if (form.exit.length > BACKTEST_MAX_EXIT_CLAUSES) {
    errors.push(`Tối đa ${String(BACKTEST_MAX_EXIT_CLAUSES)} điều kiện bán.`);
  }

  const entry = parseClauses(form.entry, errors, "Điều kiện mua");
  const exit = parseClauses(form.exit, errors, "Điều kiện bán");
  const takeProfitPct = parseOptionalPercent(
    form.takeProfitPctText,
    { label: "Chốt lời", maxPercent: MAX_TAKE_PROFIT_PERCENT },
    errors,
  );
  const stopLossPct = parseOptionalPercent(
    form.stopLossPctText,
    { label: "Cắt lỗ", maxPercent: MAX_STOP_LOSS_PERCENT },
    errors,
  );
  const maxHoldDays = parseOptionalMaxHoldDays(form.maxHoldDaysText, errors);
  const sizing = parseSizingFields(form, errors);

  if (errors.length > 0 || universe === null) {
    throw new BacktestFormValidationError(errors);
  }

  const candidate = {
    universe,
    from: form.from.trim(),
    to: form.to.trim(),
    timeframe: "1D" as const,
    entry,
    exit,
    ...(takeProfitPct === undefined ? {} : { takeProfitPct }),
    ...(stopLossPct === undefined ? {} : { stopLossPct }),
    ...(maxHoldDays === undefined ? {} : { maxHoldDays }),
    positionPctNav: sizing.positionPctNav,
    maxPositions: sizing.maxPositions,
    initialCash: sizing.initialCash,
    benchmark: form.benchmark,
  };

  const checked = backtestSpecSchema.safeParse(candidate);
  if (!checked.success) {
    throw new BacktestFormValidationError(["Thông số backtest không hợp lệ, vui lòng kiểm tra lại."]);
  }
  return checked.data;
}

export function formatTwr(twr: number | null | undefined): string {
  if (twr === null || twr === undefined) return NULL_DISPLAY;
  const pct = twr * PERCENT_SCALE;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(TWR_DECIMALS).replace(".", ",")}%`;
}

export interface UniverseNameLookup {
  readonly watchlists?: ReadonlyMap<string, string>;
  readonly screens?: ReadonlyMap<string, string>;
}

export function describeUniverse(spec: BacktestSpec, lookup?: UniverseNameLookup): string {
  const { universe } = spec;
  if (universe.kind === "symbol") return `Mã ${universe.symbol}`;
  if (universe.kind === "watchlist") {
    const name = lookup?.watchlists?.get(universe.watchlistId);
    return name ? `Danh sách: ${name}` : "Danh sách theo dõi";
  }
  const name = lookup?.screens?.get(universe.screenId);
  return name ? `Bộ lọc: ${name}` : "Bộ lọc đã lưu";
}

export function messageForBacktestError(error: unknown): string {
  return messageForError(error);
}
