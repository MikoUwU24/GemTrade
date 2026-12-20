import {
  CURRENCY_MINOR_DIGITS,
  isInternationalMarket,
  seasonCurrency,
  seasonTimeZone,
  seasonWriteSchema,
  type Season,
  type SeasonAccountKind,
  type SeasonWrite,
} from "@gemtrade/contracts";
import { parseMoneyInput } from "../../../trading/vi-number-input";
import type { SeasonMarket } from "../../seasons/season-display";

const SEASON_NAME_MAX_LENGTH = 80;
export const DISQUALIFY_REASON_MAX_LENGTH = 300;
const BASE_DEFAULT_CASH = 1_000_000_000;
const DERIVATIVES_DEFAULT_CASH = 500_000_000;
const CENT_CURRENCY_DEFAULT_CASH = 10_000_000;
const JPY_DEFAULT_CASH = 15_000_000;
const DECIMAL_BASE = 10;
const DATE_PARTS_COUNT = 3;
const MONTHS_PER_YEAR = 12;
const TWO_DIGITS = 2;
const JSON_INDENT = 2;

/** Suggested capital in minor units (BR-92, BR-199): 100 000 USD/EUR/GBP, 15 000 000 JPY. */
function defaultInitialCash(market: SeasonMarket, kind: SeasonAccountKind): number {
  if (isInternationalMarket(market)) {
    return seasonCurrency(market) === "JPY" ? JPY_DEFAULT_CASH : CENT_CURRENCY_DEFAULT_CASH;
  }
  return kind === "derivatives" ? DERIVATIVES_DEFAULT_CASH : BASE_DEFAULT_CASH;
}

/** Minor units -> the major-unit text the form shows; `parseMoneyInput` reads it back. */
function formatCashInput(amountMinor: number, market: SeasonMarket): string {
  const minorDigits = CURRENCY_MINOR_DIGITS[seasonCurrency(market)];
  return new Intl.NumberFormat("vi-VN", { maximumFractionDigits: minorDigits }).format(
    amountMinor / DECIMAL_BASE ** minorDigits,
  );
}

export interface SeasonFormState {
  readonly name: string;
  readonly market: SeasonMarket;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly endsOnEdited: boolean;
  readonly accountKind: SeasonAccountKind;
  readonly initialCashText: string;
  readonly initialCashEdited: boolean;
  readonly rulesText: string;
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

/** BR-91: default endsOn is startsOn + 1 calendar month, clamping month-end days (e.g. Jan 31 -> Feb 28/29). */
function addOneCalendarMonth(isoDate: string): string {
  const parsed = parseIsoDate(isoDate);
  if (parsed === null) return "";
  const nextMonthIndex = parsed.month;
  const targetYear = parsed.year + Math.floor(nextMonthIndex / MONTHS_PER_YEAR);
  const targetMonth = (nextMonthIndex % MONTHS_PER_YEAR) + 1;
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(parsed.day, daysInTargetMonth);
  const paddedMonth = String(targetMonth).padStart(TWO_DIGITS, "0");
  const paddedDay = String(clampedDay).padStart(TWO_DIGITS, "0");
  return `${String(targetYear)}-${paddedMonth}-${paddedDay}`;
}

function todayInMarket(market: SeasonMarket, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: seasonTimeZone(market),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function addOneCalendarDay(isoDate: string): string {
  const parsed = parseIsoDate(isoDate);
  if (parsed === null) return isoDate;
  const next = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + 1));
  const paddedMonth = String(next.getUTCMonth() + 1).padStart(TWO_DIGITS, "0");
  const paddedDay = String(next.getUTCDate()).padStart(TWO_DIGITS, "0");
  return `${String(next.getUTCFullYear())}-${paddedMonth}-${paddedDay}`;
}

export function createDefaultSeasonForm(now: Date = new Date()): SeasonFormState {
  const startsOn = addOneCalendarDay(todayInMarket("vn", now));
  return {
    name: "",
    market: "vn",
    startsOn,
    endsOn: addOneCalendarMonth(startsOn),
    endsOnEdited: false,
    accountKind: "base",
    initialCashText: formatCashInput(BASE_DEFAULT_CASH, "vn"),
    initialCashEdited: false,
    rulesText: "",
  };
}

export function seasonToFormState(season: Season): SeasonFormState {
  const hasRules = Object.keys(season.rules).length > 0;
  return {
    name: season.name,
    market: season.market,
    startsOn: season.startsOn,
    endsOn: season.endsOn,
    endsOnEdited: true,
    accountKind: season.accountKind,
    initialCashText: formatCashInput(season.initialCash, season.market),
    initialCashEdited: true,
    rulesText: hasRules ? JSON.stringify(season.rules, null, JSON_INDENT) : "",
  };
}

export function applyStartsOnChange(state: SeasonFormState, nextStartsOn: string): SeasonFormState {
  if (state.endsOnEdited) {
    return { ...state, startsOn: nextStartsOn };
  }
  const computedEndsOn = addOneCalendarMonth(nextStartsOn);
  return {
    ...state,
    startsOn: nextStartsOn,
    endsOn: computedEndsOn || state.endsOn,
  };
}

export function applyAccountKindChange(state: SeasonFormState, nextKind: SeasonAccountKind): SeasonFormState {
  if (state.initialCashEdited) {
    return { ...state, accountKind: nextKind };
  }
  return {
    ...state,
    accountKind: nextKind,
    initialCashText: formatCashInput(defaultInitialCash(state.market, nextKind), state.market),
  };
}

export function applyMarketChange(
  state: SeasonFormState,
  nextMarket: SeasonMarket,
  now: Date = new Date(),
): SeasonFormState {
  return applyMarketCapital(applyMarketDefaultStart(state, nextMarket, now), nextMarket);
}

/** Tomorrow differs between markets around midnight, so an untouched default start moves with the market. */
function applyMarketDefaultStart(state: SeasonFormState, nextMarket: SeasonMarket, now: Date): SeasonFormState {
  if (state.startsOn !== addOneCalendarDay(todayInMarket(state.market, now))) return state;
  return applyStartsOnChange(state, addOneCalendarDay(todayInMarket(nextMarket, now)));
}

/** A typed capital survives only between markets of one currency: 100 000 EUR is not 100 000 JPY. */
function applyMarketCapital(state: SeasonFormState, nextMarket: SeasonMarket): SeasonFormState {
  const accountKind = isInternationalMarket(nextMarket)
    ? "international"
    : state.accountKind === "international"
      ? "base"
      : state.accountKind;
  if (state.initialCashEdited && seasonCurrency(nextMarket) === seasonCurrency(state.market)) {
    return { ...state, market: nextMarket, accountKind };
  }
  return {
    ...state,
    market: nextMarket,
    accountKind,
    initialCashText: formatCashInput(defaultInitialCash(nextMarket, accountKind), nextMarket),
    initialCashEdited: false,
  };
}

function parseRulesJson(raw: string): { readonly ok: true; readonly rules: Record<string, unknown> } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, rules: {} };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "Thể lệ phải là đối tượng JSON hợp lệ (ví dụ: {\"note\": \"...\"})." };
    }
    return { ok: true, rules: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: "Thể lệ JSON không đúng cú pháp." };
  }
}

export type SeasonFormParseResult =
  | { readonly ok: true; readonly payload: SeasonWrite }
  | { readonly ok: false; readonly error: string };

export interface ParseSeasonFormOptions {
  readonly now?: Date;
}

export function parseSeasonFormPayload(
  state: SeasonFormState,
  options: ParseSeasonFormOptions = {},
): SeasonFormParseResult {
  const trimmedName = state.name.trim();
  if (trimmedName.length === 0) return { ok: false, error: "Vui lòng nhập tên mùa giải." };
  if (trimmedName.length > SEASON_NAME_MAX_LENGTH) {
    return { ok: false, error: `Tên mùa giải tối đa ${String(SEASON_NAME_MAX_LENGTH)} ký tự.` };
  }
  if (parseIsoDate(state.startsOn) === null || parseIsoDate(state.endsOn) === null) {
    return { ok: false, error: "Vui lòng chọn ngày bắt đầu và ngày kết thúc hợp lệ." };
  }
  if (state.startsOn <= todayInMarket(state.market, options.now)) {
    return { ok: false, error: `Ngày bắt đầu phải sau ngày hôm nay (${state.market === "vn" ? "giờ VN" : "giờ của sàn"}).` };
  }
  if (state.endsOn <= state.startsOn) {
    return { ok: false, error: "Ngày kết thúc phải sau ngày bắt đầu." };
  }
  const initialCash = parseMoneyInput(state.initialCashText, seasonCurrency(state.market));
  if (initialCash === null) {
    return { ok: false, error: "Vốn ban đầu phải là số dương hợp lệ." };
  }
  const rulesResult = parseRulesJson(state.rulesText);
  if (!rulesResult.ok) return rulesResult;

  const validated = seasonWriteSchema.safeParse({
    market: state.market,
    name: trimmedName,
    startsOn: state.startsOn,
    endsOn: state.endsOn,
    accountKind: state.accountKind,
    initialCash,
    rules: rulesResult.rules,
  });
  if (!validated.success) return { ok: false, error: "Thông tin mùa giải không hợp lệ." };
  return { ok: true, payload: validated.data };
}

export type DisqualifyValidationResult =
  | { readonly ok: true; readonly reason: string }
  | { readonly ok: false; readonly error: string };

export function validateDisqualifyReason(rawReason: string): DisqualifyValidationResult {
  const trimmed = rawReason.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Vui lòng nhập lý do loại (1–300 ký tự)." };
  }
  if (trimmed.length > DISQUALIFY_REASON_MAX_LENGTH) {
    return { ok: false, error: `Lý do loại tối đa ${String(DISQUALIFY_REASON_MAX_LENGTH)} ký tự.` };
  }
  return { ok: true, reason: trimmed };
}
