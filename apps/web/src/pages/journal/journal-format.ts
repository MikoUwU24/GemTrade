const VI_INTEGER = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
const VI_ONE_DECIMAL = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const PERCENT_SCALE = 100;
export const EMPTY_VALUE = "—";

export function formatInteger(value: number): string {
  return VI_INTEGER.format(value);
}

export function formatSignedVnd(value: number | null): string {
  if (value === null) return EMPTY_VALUE;
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${VI_INTEGER.format(rounded)} ₫`;
}

export function formatWinRate(value: number | null): string {
  return value === null ? EMPTY_VALUE : `${VI_ONE_DECIMAL.format(value * PERCENT_SCALE)}%`;
}

export function formatSessions(value: number | null): string {
  return value === null ? EMPTY_VALUE : `${VI_ONE_DECIMAL.format(value)} phiên`;
}

export function pnlTone(value: number): string {
  if (value > 0) return "text-up";
  if (value < 0) return "text-down";
  return "";
}
